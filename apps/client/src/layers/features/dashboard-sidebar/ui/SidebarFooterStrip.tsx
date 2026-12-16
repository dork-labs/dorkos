import { appRoutes } from '@/layers/shared/lib';
/**
 * The sidebar's footer: one slim tinted strip (BC-47).
 *
 * It replaces three rows of branding — a logo block, an icon bar and a version
 * line — with a single row that earns its space: the four places DorkOS goes,
 * and a permanent way to ask DorkBot for help.
 *
 * **Separation is tint, never a line.** The strip sits one step up the
 * `--sidebar-accent` ramp from the panel, which is the same perceptual direction
 * in both themes; `--muted` is banned here because it is lighter than the panel
 * in light mode and darker in dark, so the seam would flip between themes (spec
 * R1). There is no `border-t` in this subtree, deliberately.
 *
 * **The version number is gone from the chrome** (BC-44). It lives in the header
 * block's menu and in what DorkBot is told when you ask it something. The one
 * version fact that is actionable — a transient pill, present only while an
 * update genuinely is ready — used to be stacked on top of this strip; it is a
 * candidate in the sidebar's bottom slot now (`UpdatePill.tsx`, spec
 * `sidebar-simplification` D4), so it takes its turn against the other cards
 * rather than adding a fourth thing to the bottom of the panel.
 *
 * **A mini app's page is not a fifth destination.** The Apps door in the top
 * items reaches every app (DOR-3970), so this strip stays the four places
 * DorkOS itself goes.
 *
 * @module features/dashboard-sidebar/ui/SidebarFooterStrip
 */
import { useCallback, useEffect } from 'react';
import { useNavigate, useRouterState } from '@tanstack/react-router';
import { Cable, LayoutDashboard, Sparkles, Store, Users } from 'lucide-react';
import { useUpdateNotices } from '@/layers/entities/marketplace';
import { useMeshAgentPaths } from '@/layers/entities/mesh';
import { useStartNewSession } from '@/layers/entities/session';
import { isHomeSurfacePath, TOUR_ANCHORS } from '@/layers/shared/config';
import { cn, openLink, setAskDorkBotOrigin } from '@/layers/shared/lib';
import { useIsMobile } from '@/layers/shared/model';
import {
  Button,
  CORNER_COUNT_CAP,
  CountPill,
  SIDEBAR_ICON_CONTROL,
  SIDEBAR_ICON_INLINE,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/layers/shared/ui';
import { HelpRows } from '@/layers/features/report-issue';
import { FOOTER_LABELLED_ROW, SidebarFooterMenu } from './SidebarFooterMenu';

/** The system agent's fixed name on disk — how the roster is asked for DorkBot. */
const DORKBOT_AGENT_NAME = 'dorkbot';

/** One destination in the strip. */
interface Destination {
  /** Route to navigate to. */
  to: ReturnType<(typeof appRoutes)['home' | 'team' | 'marketplace' | 'connections']>['to'];
  /** Accessible name; also the tooltip. */
  label: string;
  /** The glyph. */
  icon: React.ComponentType<{ className?: string }>;
  /** Whether this route (or a sub-route of it) is what is on screen. */
  isActive: (pathname: string) => boolean;
  /** Stable tour/e2e anchor stamped on the button (see TOUR_ANCHORS). */
  testId?: string;
}

/**
 * The four places, in the order the mockup draws them.
 *
 * Home reads active across all four of its routes because Activity, Scheduled
 * and Workspaces are tabs of the home surface: the sidebar answers "which part
 * of DorkOS", the tab bar answers "which part of Home".
 */
const DESTINATIONS: readonly Destination[] = [
  { ...appRoutes.home(), label: 'Home', icon: LayoutDashboard, isActive: isHomeSurfacePath },
  {
    ...appRoutes.team(),
    label: 'Team',
    icon: Users,
    isActive: (pathname) => pathname === '/team',
    // Named `nav-agents` for the page's old title, and staying that way: it is
    // what the e2e specs click, and it moved here intact when the header nav it
    // used to live on was retired. A tour anchor that survives a component's
    // death only survives if something else stamps it.
    testId: TOUR_ANCHORS.navAgents,
  },
  {
    ...appRoutes.marketplace(),
    label: 'Marketplace',
    icon: Store,
    isActive: (pathname) => pathname === '/marketplace' || pathname.startsWith('/marketplace/'),
  },
  {
    ...appRoutes.connections(),
    label: 'Connections',
    icon: Cable,
    isActive: (pathname) => pathname === '/connections',
  },
];

/**
 * The footer strip: four destinations and the Ask DorkBot affordance.
 */
export function SidebarFooterStrip() {
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  useDevPlaygroundShortcut();
  // **One nav, two shapes.** A phone gives this the whole You tab instead of a
  // 272px footer, so the four places are named out loud, each is a thumb's
  // target, and the fold that exists only because a desktop panel was cramped
  // is named for what is behind it rather than for the fact that it is a fold.
  // A second implementation would be a second `nav-agents` anchor to keep
  // alive, and a second place for a fifth destination to be forgotten.
  const isMobile = useIsMobile();
  // Packages with an update the person hears about (DOR-3829): a neutral count
  // on Marketplace. A security fix doesn't change its tone; its Inbox card is
  // the urgent signal.
  const marketplaceUpdates = useUpdateNotices().data?.behindCount ?? 0;

  return (
    <div data-testid="sidebar-footer-strip">
      {/* One row. No `border-t`: the tint IS the separation, and the scroll-edge
          shadow on the body above is what says content continues under it. */}
      <div
        data-testid="sidebar-footer-strip-row"
        className={cn(
          'bg-sidebar-accent/60 rounded-lg',
          // `px-1` under a pointer: the strip pays 4, a 24px button centres its
          // 16px glyph 4 further in, and the footer pays 8 — so the first glyph
          // lands on the panel's 16px edge with everything else (Phase 4 S3).
          isMobile ? 'flex flex-col gap-0.5 p-1' : 'flex items-center gap-1 p-1'
        )}
      >
        {DESTINATIONS.map((destination) => (
          <DestinationButton
            key={destination.to}
            destination={destination}
            isActive={destination.isActive(pathname)}
            labelled={isMobile}
            count={destination.to === appRoutes.marketplace().to ? marketplaceUpdates : 0}
            onClick={() => navigate({ to: destination.to })}
          />
        ))}
        <div
          className={cn(
            'flex shrink-0',
            isMobile ? 'flex-col gap-0.5' : 'ml-auto items-center gap-0.5'
          )}
        >
          {/* Everything the strip has no room for, folded into one glyph — the
              account rows, the `sidebar.footer` slot, help and feedback. A real
              272px panel is what decided this, twice: as peers the footer
              contributions pushed the Ask DorkBot label onto a second line, and
              adding the operator's face alone took `scrollWidth` to 281 in a 256
              box. On a phone the fold stays — it is a genuinely long list — but
              it says what is inside it instead of being a "⋯" whose only name
              was a tooltip that touch screens do not have. */}
          <SidebarFooterMenu labelled={isMobile} />
          <AskDorkBotButton labelled={isMobile} />
        </div>
      </div>
      {/* On a phone the fold holds only the theme (and sign-out), which is not where
          anyone looks to report a problem, so help and feedback sit here in
          plain sight as rows of their own (DOR-2232). */}
      {isMobile && (
        <HelpRows
          rowClassName={FOOTER_LABELLED_ROW}
          className="bg-sidebar-accent/60 mt-2 rounded-lg p-1"
        />
      )}
    </div>
  );
}

/**
 * `⌘⇧D` opens the Dev Playground, in development builds only.
 *
 * It hangs off the footer because a global shortcut needs a component that is
 * mounted for the whole session and the strip is exactly that — the same reason
 * the footer bar this replaced owned it. `/dev` mounts outside the router, so
 * the seam classifies it as external and gives it its own window.
 */
function useDevPlaygroundShortcut(): void {
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        openLink('/dev');
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, []);
}

/** "3 updates", or "more than 9 updates" past the count the pill spells out. */
function countWords(count: number): string {
  if (count > CORNER_COUNT_CAP) return `more than ${CORNER_COUNT_CAP} updates`;
  return count === 1 ? '1 update' : `${count} updates`;
}

/**
 * One destination glyph.
 *
 * @param props - The destination, whether it is the current route, and the click.
 */
function DestinationButton({
  destination,
  isActive,
  labelled,
  count = 0,
  onClick,
}: {
  destination: Destination;
  isActive: boolean;
  /** Draw the name beside the glyph, in a thumb-sized row — the You tab. */
  labelled: boolean;
  /** How many updates wait there, drawn as a count; `0` draws none. */
  count?: number;
  onClick: () => void;
}) {
  const Icon = destination.icon;
  // "Marketplace, 3 updates": the count is part of the name, so the pill
  // itself is hidden from assistive tech.
  const name = count > 0 ? `${destination.label}, ${countWords(count)}` : destination.label;
  const button = (
    <button
      type="button"
      onClick={onClick}
      aria-label={name}
      aria-current={isActive ? 'page' : undefined}
      data-sidebar-destination=""
      data-testid={destination.testId}
      className={cn(
        'focus-ring transition-colors duration-150',
        FOOTER_LABELLED_ROW,
        isActive
          ? 'text-sidebar-accent-foreground bg-sidebar/70 font-medium'
          : 'text-sidebar-foreground/80 hover:text-sidebar-foreground hover:bg-sidebar/50'
      )}
    >
      <Icon className="size-(--size-icon-sm) shrink-0" />
      {destination.label}
      <CountPill count={count} tone="neutral" cap={CORNER_COUNT_CAP} className="ml-auto" />
    </button>
  );
  // **No tooltip here, and that is the point.** A tooltip is the only name
  // these glyphs have on a pointer device, and it is no name at all on a touch
  // screen — there is nothing to hover. The label IS the name now.
  if (labelled) return button;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {/* The real Button, `ghost icon-xs` (Phase 4 S17): 24px, the 7.2
            floor, where the raw `p-1` glyph was 24 by luck of its padding. */}
        <Button
          variant="ghost"
          size="icon-xs"
          onClick={onClick}
          aria-label={name}
          aria-current={isActive ? 'page' : undefined}
          // Structural, and load-bearing for the browser spec that guards
          // "four places — nothing else". A locator that matched the four
          // NAMES could never see a fifth, because the fifth would be filtered
          // out before the count ran; this attribute is stamped by the loop, so
          // anything added to DESTINATIONS is counted whatever it is called.
          data-sidebar-destination=""
          data-testid={destination.testId}
          className={cn(
            // `focus-ring` by name, the panel's one ring for a standalone
            // control: the Button draws the same outline, and saying so here
            // keeps the strip's controls on one recipe (Phase 4 S5).
            'focus-ring relative',
            isActive
              ? 'text-sidebar-accent-foreground bg-sidebar/70 hover:bg-sidebar/70'
              : 'text-sidebar-foreground/60 hover:text-sidebar-foreground hover:bg-sidebar/50'
          )}
        >
          <Icon className={SIDEBAR_ICON_CONTROL} />
          <CountPill count={count} tone="neutral" placement="corner" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top">{destination.label}</TooltipContent>
    </Tooltip>
  );
}

/**
 * ✦ Ask DorkBot — the permanent help affordance (BC-48), as a hook.
 *
 * It does not open docs. It opens a fresh conversation with DorkBot that already
 * knows where you were, how many agents you run and what is currently broken —
 * background the chat model composes and sends invisibly, so the composer you
 * land in is empty and focused, waiting for your own words.
 *
 * A hook rather than only a button, because a phone reaches the same act from a
 * bottom-bar destination instead of a 20px glyph (P4). One implementation, two
 * renderings — a second copy would be a second chance for the seed or the
 * origin to be forgotten.
 *
 * `ready` is `false` until the roster answers with DorkBot's registered ID: a
 * control that silently does nothing is worse than one that says it is not
 * ready yet.
 */
export function useAskDorkBot(): { ask: () => void; ready: boolean } {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const startNewSession = useStartNewSession();
  const { data: mesh } = useMeshAgentPaths();
  const dorkbotId = mesh?.agents.find((agent) => agent.name === DORKBOT_AGENT_NAME)?.id;

  const ask = useCallback(() => {
    if (dorkbotId === undefined) return;
    // Recorded BEFORE the navigation, because after it the address bar says
    // `/session` and the page somebody came from is unrecoverable.
    setAskDorkBotOrigin(pathname);
    startNewSession(undefined, { agentId: dorkbotId, seed: 'dorkbot-help' });
  }, [dorkbotId, pathname, startNewSession]);

  return { ask, ready: dorkbotId !== undefined };
}

/**
 * The strip's ✦ Ask DorkBot glyph — {@link useAskDorkBot}, wearing a button.
 *
 * @param props - Whether to draw it as a thumb-sized row (the You tab).
 */
function AskDorkBotButton({ labelled }: { labelled: boolean }) {
  const { ask, ready } = useAskDorkBot();

  if (labelled) {
    return (
      <button
        type="button"
        onClick={ask}
        disabled={!ready}
        aria-label="Ask DorkBot"
        className={cn(
          'text-sidebar-foreground/70 hover:text-sidebar-foreground hover:bg-sidebar/50 focus-ring font-medium whitespace-nowrap transition-colors duration-150 disabled:pointer-events-none disabled:opacity-50',
          FOOTER_LABELLED_ROW
        )}
      >
        <Sparkles className="size-(--size-icon-sm) shrink-0" />
        Ask DorkBot
      </button>
    );
  }

  // **A primary door, so it reads at the body's small size** (Phase 4 S8). It
  // was 11px beside a 12px glyph, the type size of incidental metadata, on the
  // one control that answers "where do I get help". `ghost xs` is 12/24 with
  // an inline glyph; the label still fits the 272px strip on one line.
  return (
    <Button
      variant="ghost"
      size="xs"
      onClick={ask}
      disabled={!ready}
      aria-label="Ask DorkBot"
      className="text-sidebar-foreground/70 hover:text-sidebar-foreground hover:bg-sidebar/50 focus-ring whitespace-nowrap"
    >
      <Sparkles className={SIDEBAR_ICON_INLINE} />
      Ask DorkBot
    </Button>
  );
}
