import { useCallback, useEffect, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';
import {
  Button,
  Tabs,
  TabsList,
  TabsTrigger,
  Tooltip,
  TooltipTrigger,
  TooltipContent,
  ContributedIcon,
  IdentityAvatar,
  type TabActivationSource,
} from '@/layers/shared/ui';
import { cn } from '@/layers/shared/lib/utils';
import { hashToHslColor, initialOf, useBlockBuddies } from '@/layers/shared/lib';
import type { AuthorRef } from '@dorkos/shared/room-schemas';
import {
  revealInScroller,
  useAppStore,
  useExtensionRegistry,
  useScrollOverflow,
  type RightPanelContribution,
} from '@/layers/shared/model';
import { TabUnreadDot, tabAccessibleName } from './TabUnreadDot';

/** DOM id of the right-panel content region the active tab controls. */
export const RIGHT_PANEL_PANEL_ID = 'right-panel-content';

/** Stable DOM id for a right-panel contribution's tab — links panel `aria-labelledby` to it. */
export function rightPanelTabDomId(contributionId: string): string {
  return `right-panel-tab-${contributionId}`;
}

interface PanelHeaderContribution extends RightPanelContribution {
  category?: string;
  author?: AuthorRef;
  watchers?: AuthorRef[];
  unread?: boolean;
  pinned?: boolean;
  /** No close control and no Delete-to-close (FB-60). */
  permanent?: boolean;
}
interface RightPanelHeaderProps {
  /**
   * The visible panel contributions, in tab order. The tab strip renders one
   * button per entry when there are 2+; the container is the single source of
   * truth for which contributions are visible (route + transport filtering).
   */
  contributions: PanelHeaderContribution[];
  /** Optional actions rendered to the left of the close button (the active tab's `headerActions`). */
  actions?: ReactNode;
  activeId?: string | null;
  onActivate?: (id: string, source?: TabActivationSource) => void;
  onCloseView?: (id: string) => void;
}

/**
 * Shared header bar for the right panel.
 *
 * Rendered exactly once by {@link RightPanelContainer}, above the active
 * panel's content, so the tab strip and close button are structurally
 * guaranteed — a panel contribution can never omit or break them. Shows a
 * segmented tab control when 2+ contributions are visible; with exactly one it
 * names that single panel (icon + title) instead of leaving the header a blank
 * bar, and renders the active tab's `headerActions` beside the close button.
 */
export function RightPanelHeader({
  contributions,
  actions,
  activeId,
  onActivate,
  onCloseView,
}: RightPanelHeaderProps) {
  const setRightPanelOpen = useAppStore((s) => s.setRightPanelOpen);
  const activeTab = useAppStore((s) => s.activeRightPanelTab);
  const setActiveTab = useAppStore((s) => s.setActiveRightPanelTab);

  return (
    <div
      className="flex w-full items-center justify-between px-3 py-2"
      data-slot="right-panel-header"
    >
      {contributions.length > 1 || onActivate ? (
        <TabStrip
          contributions={contributions}
          activeTab={activeId === undefined ? activeTab : activeId}
          onActivate={onActivate ?? setActiveTab}
          onCloseView={onCloseView}
        />
      ) : contributions.length === 1 ? (
        // Single panel: name it (icon + title) instead of a blank bar. Not a
        // tab/tablist — a quiet title — so the "no tab strip with one
        // contribution" contract holds.
        <div className="text-foreground flex items-center gap-1.5 px-1 text-xs font-medium">
          <ContributedIcon
            icon={contributions[0]!.icon}
            className="text-muted-foreground size-3.5"
          />
          <span>{contributions[0]!.title}</span>
        </div>
      ) : (
        <div />
      )}

      <div className="flex shrink-0 items-center gap-1 pl-1">
        {actions}
        {/* Close button */}
        <Button
          variant="ghost"
          size="icon-md"
          aria-label="Close panel"
          className="size-11 shrink-0 lg:size-7"
          onClick={() => setRightPanelOpen(false)}
        >
          <X className="size-3.5" />
        </Button>
      </div>
    </div>
  );
}

/**
 * The segmented tab control, which scrolls rather than clipping.
 *
 * Six tabs are wider than a 375px overlay panel, and a tab pushed past the edge
 * with no way to reach it is a lost surface. Each tab keeps its full width
 * (`shrink-0`, no wrapping) so labels stay readable while scrolling, and a fade is
 * drawn over whichever edge still has tabs behind it — reachable is not the same
 * as discoverable, and macOS shows no scrollbar until you already scrolled.
 *
 * The fade is drawn ONLY when something is actually behind it (ADR
 * 260725-004456: the status line's old fade advertised items that could not be
 * reached at all, which is worse than no affordance).
 *
 * **The selected tab is always brought into view.** Clicking a tab scrolls it in
 * for free, because a click focuses it and the browser reveals what it focuses —
 * so nothing that a person operates by hand ever showed the bug. Everything else
 * does: a tab activated by a server `ui_command` (the agent opening the canvas),
 * by a restored per-agent layout, or by the panel being dragged narrower left the
 * selected tab cut off at the edge with its label half-drawn, and the fade over it
 * reads as a smudge on the pill rather than as "there is more this way"
 * (DOR-471). So the reveal is explicit rather than borrowed from focus.
 *
 * @param props - The visible contributions, the active tab, and the roving-tab props builder.
 * @param props.contributions - The visible panel contributions, in tab order.
 * @param props.activeTab - Id of the selected tab, or `null`.
 * @param props.onActivate - Called with a contribution's id when its tab is selected.
 */
function TabStrip({
  contributions,
  activeTab,
  onActivate,
  onCloseView,
}: {
  contributions: PanelHeaderContribution[];
  activeTab: string | null;
  onActivate: (id: string, source?: TabActivationSource) => void;
  onCloseView?: (id: string) => void;
}) {
  const buddies = useBlockBuddies();
  const scrollerRef = useRef<HTMLDivElement>(null);
  const activationSource = useRef<TabActivationSource>('keyboard');
  const tablistRef = useRef<HTMLDivElement>(null);
  // An extension's marker joins its tab's accessible name (spec §6.7).
  const tabMarkers = useExtensionRegistry((s) => s.tabMarkers);
  // Which edge still has tabs behind it. The same hook the home tab bar and the
  // pinned triage header draw their cues from — "is anything hidden past this
  // edge" has one answer in this codebase, and its 1px slack rule and its
  // re-measure-on-every-commit rule live with it rather than in three copies.
  const edges = useScrollOverflow(scrollerRef, 'horizontal');

  /**
   * Scroll the least distance that puts the selected tab fully inside the strip.
   *
   * The tab is found by its stable DOM id rather than by `aria-selected`, so the
   * reveal cannot silently no-op: a route or transport change can leave
   * `activeTab` pointing at a contribution that is momentarily not rendered (see
   * {@link RightPanelContainer}), and during that frame no tab carries
   * `aria-selected="true"` at all. Keyed on the id, the effect below simply runs
   * again when the tab set that made it renderable changes.
   */
  const selectedTab = useCallback((): HTMLElement | null => {
    const el = scrollerRef.current;
    if (!el || !activeTab) return null;
    return el.querySelector<HTMLElement>(`#${CSS.escape(rightPanelTabDomId(activeTab))}`);
  }, [activeTab]);

  const revealActiveTab = useCallback(() => {
    const el = scrollerRef.current;
    const tab = selectedTab();
    if (!el || !tab) return;
    revealInScroller(el, tab);
  }, [selectedTab]);

  // Re-reveal on any size change: the panel is resizable, so a strip that fitted
  // a moment ago can leave the selected tab behind an edge.
  //
  // **All three boxes, and sharing the fades' observer is not enough.**
  // `useScrollOverflow` watches the scroller too, but it watches it to answer a
  // different question and it does not run this. Dropping the scroller from
  // THIS list left the reveal blind to the one case that resizes only the scroll
  // box: dragging the panel divider narrower. Measured on the real component —
  // a tab that fitted at 340px, with the box then narrowed to 200px, stays at
  // `scrollLeft: 0` with its label half-drawn, which is verbatim one of the
  // three failures DOR-471 was written for.
  //
  // Each box answers its own part. The scroller gives the viewport the reveal
  // compares against. The tablist is the content, which can change size on its
  // own — a late web font, a contribution renaming its tab — while the box does
  // not. And the selected tab itself is what the reveal exists to keep on
  // screen: anything that moves or resizes it (a sibling tab widening as its
  // label resolves) invalidates a scroll position that was correct when it was
  // set, which is what left the reveal one tab's width short of the edge.
  //
  // Keyed on the tab ids, not their count: a route change can swap one
  // contribution for another and leave the count alone, and that is exactly when
  // the strip's content width changes underneath a stale reading.
  const tabIds = contributions.map((c) => c.id).join(',');
  useEffect(() => {
    revealActiveTab();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(revealActiveTab);
    for (const el of [scrollerRef.current, tablistRef.current, selectedTab()]) {
      if (el) observer.observe(el);
    }
    return () => observer.disconnect();
  }, [revealActiveTab, selectedTab, tabIds]);

  return (
    // `value={activeTab ?? ''}` rather than `?? undefined`: Radix treats
    // `undefined` as "uncontrolled" and warns the moment `activeTab` first
    // resolves to a real id (the auto-select effect in RightPanelContainer
    // flips it from null to a contribution's id on the next tick). `''`
    // never matches a contribution's id, so it keeps Tabs controlled for its
    // whole lifetime and selects nothing during that window instead of
    // handing selection to Radix's own uncontrolled state.
    <Tabs
      asChild
      value={activeTab ?? ''}
      onValueChange={(id) => {
        onActivate(id, activationSource.current);
        activationSource.current = 'keyboard';
      }}
    >
      <div className="relative min-w-0 flex-1">
        <div
          ref={scrollerRef}
          onScroll={edges.onScroll}
          // `overflow-y-hidden` is explicit on purpose: with `overflow-x: auto` and a
          // `visible` cross axis, CSS promotes the used `overflow-y` to `auto` too,
          // which clips the active tab's `shadow-sm` and the focus ring against the
          // scroll box. The `-my-1 py-1` pair gives both 4px of room without making
          // the header any taller.
          //
          // Below desktop (DOR-3075) the strip also snaps to a tab's start and
          // keeps a fade's width of room past its last tab, so a resting strip
          // and a strip scrolled to its end never leave a tab half-drawn under
          // the fade beside the panel's buttons. The docked desktop strip is
          // unchanged.
          data-testid="right-panel-tabs-scroller"
          className="-my-1 overflow-x-auto overflow-y-hidden py-1 max-lg:snap-x max-lg:snap-proximity max-lg:scroll-px-6 max-lg:pe-6"
        >
          <TabsList
            ref={tablistRef}
            responsive={false}
            aria-label="Right panel tabs"
            // The floor is the row with a close button in it, so the strip keeps its
            // height whichever tab is selected, and while a tab waits to come back.
            className="bg-accent/60 h-auto min-h-9 justify-start gap-0.5 rounded-lg p-0.5"
          >
            {contributions.map((contribution) => {
              const isActive = contribution.id === activeTab;
              return (
                <div
                  key={contribution.id}
                  className="group/view relative flex shrink-0 items-center py-2 max-lg:snap-start md:py-0"
                >
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <TabsTrigger
                        value={contribution.id}
                        data-view-category={contribution.category ?? contribution.id}
                        onPointerDown={() => {
                          activationSource.current = 'pointer';
                        }}
                        onKeyDown={(event) => {
                          activationSource.current = 'keyboard';
                          if (event.key === 'Delete' && onCloseView && !contribution.permanent) {
                            event.preventDefault();
                            const index = contributions.findIndex((c) => c.id === contribution.id);
                            const neighbor = contributions[index + 1] ?? contributions[index - 1];
                            const fallback = event.currentTarget
                              .closest('[data-slot="right-panel-header"]')
                              ?.querySelector<HTMLButtonElement>('[aria-label="Add view"]');
                            onCloseView(contribution.id);
                            requestAnimationFrame(() => {
                              if (neighbor)
                                document.getElementById(rightPanelTabDomId(neighbor.id))?.focus();
                              else fallback?.focus();
                            });
                          }
                        }}
                        aria-label={[
                          tabAccessibleName(
                            contribution.title,
                            tabMarkers[contribution.id] ?? null
                          ),
                          contribution.author && `Posted by ${contribution.author.displayName}`,
                          contribution.unread && 'Unread',
                          contribution.watchers?.length &&
                            `${contribution.watchers.map((w) => w.displayName).join(', ')} ${contribution.watchers.length === 1 ? 'is' : 'are'} looking at this.`,
                        ]
                          .filter(Boolean)
                          .join(', ')}
                        id={rightPanelTabDomId(contribution.id)}
                        aria-controls={isActive ? RIGHT_PANEL_PANEL_ID : undefined}
                        // Driven off `isActive`, not `data-[state=active]`: the
                        // `TooltipTrigger asChild` wrapping this element
                        // composes its own `data-state` onto it (Radix's
                        // Tooltip trigger tracks open/closed the same
                        // attribute name Tabs uses for selected/unselected),
                        // which wins the collision and leaves every tab
                        // stamped `data-state="closed"` regardless of
                        // selection. A prop the Tooltip cannot overwrite is
                        // the only reliable signal here.
                        className={cn(
                          'text-muted-foreground hover:text-foreground text-3xs shrink-0 gap-1.5 rounded-md px-2.5 py-1',
                          isActive && 'bg-background text-foreground shadow-sm'
                        )}
                      >
                        <ContributedIcon icon={contribution.icon} className="size-3.5" />
                        {contribution.author && (
                          <span title={`Posted by ${contribution.author.displayName}`}>
                            <IdentityAvatar
                              size="xs"
                              kind={contribution.author.kind}
                              color={
                                contribution.author.color ?? hashToHslColor(contribution.author.id)
                              }
                              emoji={contribution.author.emoji}
                              nickname={contribution.author.nickname}
                              imageUrl={contribution.author.imageUrl}
                              fallback={initialOf(contribution.author.displayName)}
                            />
                          </span>
                        )}
                        <span className="max-w-28 truncate">{contribution.title}</span>
                        {contribution.pinned && <span aria-label="Pinned">·</span>}
                        {contribution.unread && (
                          <span
                            data-testid="canvas-tab-unread"
                            data-slot="canvas-tab-unread"
                            aria-label="Unread"
                            className="bg-primary size-1.5 rounded-full"
                          />
                        )}
                        {!!contribution.watchers?.length && (
                          <>
                            <span
                              data-slot="canvas-tab-watchers"
                              aria-hidden
                              className={cn(
                                'flex shrink-0',
                                buddies.on ? 'items-center gap-0.5' : '-space-x-1'
                              )}
                            >
                              {contribution.watchers.slice(0, 3).map((watcher) => (
                                <IdentityAvatar
                                  key={watcher.id}
                                  size="xs"
                                  className={
                                    buddies.draws(watcher.nickname)
                                      ? 'text-3xs shrink-0'
                                      : 'ring-background text-3xs size-3.5 ring-1'
                                  }
                                  nickname={watcher.nickname}
                                  kind={watcher.kind}
                                  color={watcher.color ?? hashToHslColor(watcher.id)}
                                  emoji={watcher.emoji}
                                  imageUrl={watcher.imageUrl}
                                  badge={null}
                                  fallback={initialOf(watcher.displayName)}
                                />
                              ))}
                              {contribution.watchers.length > 3 && (
                                <span className="text-3xs">
                                  +{contribution.watchers.length - 3}
                                </span>
                              )}
                            </span>
                            <span className="sr-only">
                              {contribution.watchers.map((w) => w.displayName).join(', ')}{' '}
                              {contribution.watchers.length === 1 ? 'is' : 'are'} looking at this.
                            </span>
                          </>
                        )}
                        <TabUnreadDot contributionId={contribution.id} />
                      </TabsTrigger>
                    </TooltipTrigger>
                    <TooltipContent side="bottom">{contribution.title}</TooltipContent>
                  </Tooltip>
                  {onCloseView && isActive && !contribution.permanent && (
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      tabIndex={-1}
                      aria-label={`Close ${contribution.title} view`}
                      className="relative size-6 after:absolute after:inset-x-0 after:-inset-y-2 md:after:hidden"
                      onClick={() => onCloseView(contribution.id)}
                    >
                      <X className="size-3" />
                    </Button>
                  )}
                </div>
              );
            })}
          </TabsList>
        </div>
        {/* Purely decorative, and never in the way of the tab it is drawn over. */}
        {edges.start && (
          <div
            aria-hidden
            data-testid="right-panel-tabs-fade-start"
            className="from-sidebar via-sidebar/70 pointer-events-none absolute inset-y-0 left-0 w-6 bg-gradient-to-r to-transparent"
          />
        )}
        {edges.end && (
          <div
            aria-hidden
            data-testid="right-panel-tabs-fade-end"
            className="from-sidebar via-sidebar/70 pointer-events-none absolute inset-y-0 right-0 w-6 bg-gradient-to-l to-transparent"
          />
        )}
      </div>
    </Tabs>
  );
}
