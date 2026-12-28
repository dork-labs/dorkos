import { useCallback, useState } from 'react';
import { BellOff, Pause } from 'lucide-react';
import type { AgentManifest } from '@dorkos/shared/mesh-schemas';
import type { SidebarItemRef } from '@dorkos/shared/config-schema';
import { getAgentDisplayName, useBlockBuddies } from '@/layers/shared/lib';
import {
  CountPill,
  SIDEBAR_FACE,
  SidebarRow,
  type IdentityStatus,
  type SidebarRowMotion,
} from '@/layers/shared/ui';
import { AgentAvatar, type AgentVisual } from '@/layers/entities/agent';
import { useAgentHottestStatus, type SessionBorderKind } from '@/layers/entities/session';
import { useAgentRowMenuNodes } from './AgentRowMenuItems';
import { AgentActivityBadge } from './AgentActivityBadge';
import { ROW_QUIET_MARK_CLASS } from './row-glyph';
import { LiveSessionsChip } from './LiveSessionsChip';
import { SessionSwitcher } from './SessionSwitcher';
import type { SidebarUnread } from '../model/build-sidebar-model';
import type { SortableBindings } from './dnd/SidebarDndPrimitives';
import { directedCountCap, directedCountLabel } from './rooms/directed-count-label';

/**
 * The empty id list the roster's status hook is called with, hoisted so it is
 * one array rather than a fresh one per render.
 *
 * The row has no session list to give it — that was the panel's, and the panel
 * is gone — and it does not need one: `useAgentHottestStatus` matches the fleet
 * status fan-out by `cwd`, which is what let a COLLAPSED row light up even when
 * the panel existed.
 */
const EMPTY_SESSION_IDS: string[] = [];

/** The pose each row mark puts a buddy in. Anything else is news about a chat, not the agent. */
const FACE_STATUS: Partial<Record<SessionBorderKind, IdentityStatus>> = {
  streaming: 'working',
  pendingApproval: 'needs-you',
  error: 'error',
};

interface AgentListItemProps {
  path: string;
  agent: AgentManifest | null;
  /** Disambiguated display name (computed by parent to resolve duplicates). */
  displayName?: string;
  /**
   * The agent's face and colour, resolved by the sidebar's item view model.
   *
   * Passed in rather than resolved here so one layer owns every face the sidebar
   * draws — a direct message has to resolve the same agent's face from a room's
   * roster, and the two must agree (sidebar-groups §3.1).
   */
  visual: AgentVisual;
  isActive: boolean;
  /**
   * Whether this agent is muted — individually, or via its containing
   * group's mute lens (computed once by the orchestrator so every appearance
   * of the same agent, wherever it is drawn, renders muted identically).
   * Drops the activity badge and live-work border emphasis, dims the row,
   * and shows a small mute glyph after the name; the row stays in place and
   * clickable (DOR-339).
   */
  isMuted?: boolean;
  /**
   * Whether this agent is paused everywhere (spec `audit-trail` PR5), as the
   * sidebar's one read of the paused set answers it. Draws a pause mark after
   * the name; nothing else about the row changes.
   */
  isPaused?: boolean;
  /**
   * How many of this agent's sessions are live right now, when that is enough
   * to be worth saying — `SidebarRowModel.liveCount`, straight off the model.
   *
   * Absent means no chip. The model omits it below `LIVE_CHIP_MIN`
   * (`model/rules/section-rows.ts`), so the threshold is decided in one place
   * and this row cannot disagree with the number it draws. It used to count for
   * itself, which meant sixty rows each holding their own store subscription to
   * answer a question the model had already answered.
   */
  liveCount?: number;
  /**
   * What the agent's Direct chat has waiting — `SidebarRowModel.unread`, which
   * the model fills from that conversation when it is drawn as this row rather
   * than as a row of its own. Bold for new messages, and a count, because every
   * message in a direct message is addressed to you. Absent or `none` draws
   * nothing.
   */
  unread?: SidebarUnread;
  onSelect: () => void;
  /**
   * View this agent's profile — what its face opens, and the menu item beside it.
   *
   * The sidebar always supplies one: `SidebarChrome.viewProfileFor` falls back
   * to the docked PANEL for an agent the fleet cannot name, which opens and says
   * the agent is gone rather than drawing a profile. Optional only so a showcase
   * can draw the row without a destination — and the face is then plain,
   * unclickable art rather than a control that opens nothing.
   */
  onViewProfile?: () => void;
  /** Open the inline group-create flow, moving this agent into the new group on commit. */
  onRequestNewGroup: (ref: SidebarItemRef) => void;
  /** Open one of this agent's sessions — what the switcher's `↵` does. */
  onSessionClick: (sessionId: string) => void;
  /** Start a fresh conversation with this agent. */
  onNewSession: () => void;
  /** Drag bindings applied to the row's root when the sidebar drag layer is active. */
  sortable?: SortableBindings;
  /** Continuity motion for this row's list item (spec D5), passed straight through. */
  rowMotion?: SidebarRowMotion;
}

/**
 * One agent in the roster — a {@link SidebarRow} call site, plus the one thing
 * the row grammar has no slot for: the "N live" chip.
 *
 * - Click: opens the conversation you were having with this agent, or starts a
 *   fresh one when there is none (BC-34). It does not unfold, and it does not
 *   toggle — **an agent is a teammate, not a folder.**
 * - The "N live" chip (two or more concurrent sessions): opens the session
 *   switcher, where depth now lives (BC-35).
 * - Right-click / long-press / "⋮": the same menu, from one node list.
 *
 * **The inline three-session panel is gone.** It could show three of fourteen
 * sessions, said nothing about what any of them was doing, and turned the one
 * row an operator clicks most into a disclosure triangle.
 * {@link SessionSwitcher} replaces it: every chat, in the one chat list the
 * profile draws too, with the verbs the panel could never carry.
 */
export function AgentListItem({
  path,
  agent,
  displayName: displayNameProp,
  visual,
  isActive,
  isMuted = false,
  isPaused = false,
  liveCount,
  unread,
  onSelect,
  onViewProfile,
  onRequestNewGroup,
  onSessionClick,
  onNewSession,
  sortable,
  rowMotion,
}: AgentListItemProps) {
  const displayName =
    displayNameProp ?? getAgentDisplayName(agent, path.split('/').pop() ?? 'Agent');
  const [switcherOpen, setSwitcherOpen] = useState(false);

  // Aggregate status across all sessions for the activity dot. The path enables
  // fleet-wide cwd matching: the row is handed no session list, but
  // `session_status` fan-outs carry each live session's cwd.
  const rawAgentStatus = useAgentHottestStatus(EMPTY_SESSION_IDS, path);
  // Mute suppresses every attention-driven emphasis at once: force the status
  // this row renders from to idle-shaped, regardless of the agent's real live
  // work, so the activity badge (which returns null for 'idle') drops with it
  // (DOR-339 decision 4).
  //
  // **The pulsing left border is gone, and its removal is the point.** "Working"
  // used to render five different ways in three colour spellings across this
  // cockpit, and this row carried two of them at once — an animated border AND a
  // badge, saying the same thing twice in two vocabularies. Live state now rides
  // the shared status tokens: the badge here, the dot on the face
  // (design-decisions §6, cleanups 1 and 3).
  //
  // **Except a request** (DOR-3236): mute silences chatter, never something
  // waiting on you. A muted agent with an approval or a question pending keeps
  // its needs-you dot, at full strength, beside its dimmed name and mute icon;
  // once it is answered the row is plainly muted again.
  const agentStatus =
    isMuted && rawAgentStatus.kind !== 'pendingApproval'
      ? { kind: 'idle' as const, label: rawAgentStatus.label }
      : rawAgentStatus;
  const wearsBuddy = useBlockBuddies().draws(visual.nickname);
  // A muted agent asks for nothing, and a chip counting its live work would be
  // asking. The switcher stays reachable from ⌘K, which is a place the operator
  // went on purpose.
  //
  // The presence of `liveCount` IS the threshold: the model omits it below
  // `LIVE_CHIP_MIN`, so there is no second number here to fall out of step.
  const chipCount = isMuted ? undefined : liveCount;
  // The Direct chat's waiting messages. The count arrives already through the
  // mute rule (`deriveUnreadSignal`), so it is drawn as given; the bold is the
  // row's own and goes with the agent's mute like every other emphasis here.
  const emphasized = (unread?.tier ?? 'none') !== 'none' && !isMuted;
  const directedCount = unread?.tier === 'directed' ? unread.count : undefined;

  // The handler and its accessible name as ONE value, because they are one
  // decision: an agent the roster cannot name gets neither, and the face is
  // plain art rather than a control that opens an empty drawer.
  //
  // It reaches the ROW rather than the lockup. `AgentIdentity` would happily
  // make the face its own `<button>`, but the row around it is a `<button>` too
  // now, and a button inside a button is invalid HTML that assistive tech
  // announces unpredictably — so `SidebarRow` draws the control as an overlay
  // on the glyph's square, one level out, with the same target and the same
  // label (DOR-957's behaviour, kept exactly).
  const faceControl =
    onViewProfile !== undefined
      ? { onClick: onViewProfile, label: `Open ${displayName}’s profile` }
      : undefined;

  const openSwitcher = useCallback(() => setSwitcherOpen(true), []);

  // "New group…" mounts an inline editor and carries `opensInput: true`, which
  // is what arms the shared surface's close-focus guard (DOR-329) — for all
  // three renderings at once, rather than once per Radix family as it used to
  // be.
  //
  // The switcher and the profile are in here because a thumb has no
  // other way to them: both are satellites of the row on desktop — the "N live"
  // chip and the face — and both are targets a phone cannot make big enough
  // without eating the row's own words. The menu is the one surface that grows
  // for free.
  const menuNodes = useAgentRowMenuNodes({
    path,
    onOpenSessions: openSwitcher,
    onViewProfile: onViewProfile ?? null,
    onNewSession,
    onRequestNewGroup,
  });

  return (
    <>
      <SidebarRow
        dataSlot="agent-list-item"
        // The row's OWN verb, first — and it has to be spelled out because the
        // row's visible content is a face and a badge. The drag layer makes the
        // wrapper a button too, which takes its accessible name from its contents
        // in DOM order; with nothing here it opened with the FACE's label and
        // announced as "Open Scout's profile", which is the one thing pressing the
        // row does not do.
        srLabel={`Switch to ${displayName}`}
        // **The face is the glyph, and the name is the title** — the same two
        // slots a channel row and a conversation row fill (D1). It used to hand
        // the whole `AgentIdentity` lockup to the TITLE slot with no glyph at
        // all, so an agent row reached the label column by its own arithmetic:
        // its face landed 4px left of every other row's, its name was 12px
        // where the rest of the panel is 13, and the profile control the row
        // draws over the glyph square sat 8px off the face it was supposed to
        // cover. One slot for one mark is what makes `#`, a single face and an
        // agent's face line up.
        glyph={
          <AgentAvatar
            color={visual.color}
            emoji={visual.emoji}
            size="xs"
            nickname={visual.nickname}
            // A buddy acts out the row's own mark. The emoji has no pose, and the
            // mark beside its name already says it, so it wears no second dot.
            status={(wearsBuddy && FACE_STATUS[agentStatus.kind]) || 'idle'}
            // `SIDEBAR_FACE` grows the slot to 24 on a phone: the full buddy, not the mini.
            buddyPhoneSize={24}
            className={SIDEBAR_FACE}
          />
        }
        title={displayName}
        // The FACE opens the profile; the row keeps its own click, which selects
        // the agent and opens its last conversation.
        glyphAction={faceControl}
        isActive={isActive}
        emphasized={emphasized}
        muted={isMuted}
        onSelect={onSelect}
        menuNodes={menuNodes}
        actionsLabel={`${displayName} actions`}
        drag={sortable}
        {...(rowMotion === undefined ? {} : { rowMotion })}
        // An agent's name sits a step heavier than a place's at rest; the bold
        // unread rung brings its own weight, which this would otherwise undo.
        className={emphasized ? undefined : 'font-medium'}
        trailing={
          <>
            {isMuted && <BellOff className={ROW_QUIET_MARK_CLASS} aria-label="Muted" />}
            {/* Paused everywhere (spec `audit-trail` PR5): a quiet mark after
                the name, like the mute one. The row stays clickable: a paused
                agent is still readable and messageable. */}
            {isPaused && (
              <Pause
                className={ROW_QUIET_MARK_CLASS}
                aria-label="Paused"
                data-testid="agent-row-paused"
              />
            )}
            {/*
              No chip here: `trailingAction` below draws it, and reserves its own
              width inside this slot. The dot and the chip are still mutually
              exclusive — the chip carries a dot of its own, so showing both
              would say "working" twice in two vocabularies. Needs-you is the
              exception: the chip only says "live", so a live agent waiting on
              you would lose the one mark that is for you (Phase 4 §4).
            */}
            {(chipCount === undefined || agentStatus.kind === 'pendingApproval') && (
              <AgentActivityBadge status={agentStatus.kind} label={agentStatus.label} />
            )}
            {/* The chip hides the error mark but not the buddy's error pose, so say it. */}
            {wearsBuddy && chipCount !== undefined && agentStatus.kind === 'error' && (
              <span className="sr-only">{agentStatus.label}</span>
            )}
            {directedCount !== undefined && (
              <CountPill
                count={directedCount}
                cap={directedCountCap('messages')}
                label={directedCountLabel(directedCount, 'messages')}
              />
            )}
          </>
        }
        // The row's own trailing satellite (DOR-1111). It replaces a hand-rolled
        // overlay this call site used to park in the `expansion` slot, which had
        // to guess the row's right gutter — and guessed it from the source
        // rather than the DOM, so the chip landed 20px inside its own
        // reservation and painted over the truncated agent name.
        //
        // The row now owns placement AND reservation: it draws `content` twice,
        // once invisibly inside `trailing` so the title ellipsizes before it
        // reaches the chip, once as the overlay. Which is also why the chip is a
        // plain span — the invisible copy lives inside the row's `<button>`, and
        // a focusable in there is a button nested in a button. The primitive
        // `console.error`s in development if that rule is broken.
        {...(chipCount === undefined
          ? {}
          : {
              trailingAction: {
                content: <LiveSessionsChip count={chipCount} />,
                onClick: openSwitcher,
                label: `${chipCount} live chats, open the chat switcher for ${displayName}`,
              },
            })}
      />
      {/*
        Mounted while the chip is on offer, and kept mounted while the surface is
        closing — a switcher unmounted the instant it is dismissed skips its own
        exit animation. It costs nothing at rest: closed, it renders no portal
        and asks for no sessions, so the row still fetches nothing of its own.
      */}
      {(chipCount !== undefined || switcherOpen) && (
        <SessionSwitcher
          agentPath={path}
          agentName={displayName}
          agentVisual={visual}
          open={switcherOpen}
          onOpenChange={setSwitcherOpen}
          onSelectSession={onSessionClick}
          onNewSession={onNewSession}
        />
      )}
    </>
  );
}
