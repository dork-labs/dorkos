/**
 * How a notification draws, and where it goes when it is clicked.
 *
 * Kept out of the row components because three surfaces draw the same rows —
 * the bell's Activity list, an agent's profile, and home's activity group — and
 * a mark or a destination that disagreed between them would be the same event
 * telling two stories. Pure functions, so the mapping is a thing a test can
 * assert without mounting anything.
 *
 * @module entities/notifications/lib/notification-presentation
 */
import { appRoutes } from '@/layers/shared/lib';
import {
  Bell,
  CalendarClock,
  CheckCircle2,
  CircleAlert,
  Clock,
  Download,
  Hourglass,
  KeyRound,
  LogIn,
  Mail,
  MailX,
  MessageCircleQuestion,
  MessageSquare,
  MonitorSmartphone,
  Puzzle,
  RotateCcw,
  ShieldAlert,
  ShieldQuestion,
  Sparkles,
  TriangleAlert,
  UserRoundCheck,
  WifiOff,
  type LucideIcon,
  Hand,
  Coins,
} from 'lucide-react';
import type { NotificationDTO, NotificationKind } from '@dorkos/shared/notification-schemas';
import { toSession } from '@/layers/shared/lib';

/**
 * The Settings tab that holds every runtime's sign-in.
 *
 * Spelled here as well as in `ErrorMessageBlock` because the two live in
 * different FSD layers (an entity may not import from a feature) and this is one
 * short string, not shared logic worth a `shared/` home of its own.
 */
const RUNTIMES_SETTINGS_TAB = 'runtimes';

/** The Settings tab that lists every extension, where one can be turned on (DOR-2517). */
const EXTENSIONS_SETTINGS_TAB = 'extensions';

/** The Settings tab that holds Chat from the web, where it can be paused (DOR-2946). */
const ACCOUNT_SETTINGS_TAB = 'account';

/**
 * Where a notification row navigates.
 *
 * A route and its search params rather than a URL string, because that is what
 * TanStack Router takes and building the string by hand is how a deep link
 * quietly stops matching the route it was written for.
 */
export interface NotificationLink {
  /** The route path. */
  to: string;
  /** Its search params. */
  search: Record<string, unknown>;
}

/**
 * The mark drawn beside each kind of notification.
 *
 * A lookup table rather than a function, because a component reads it during
 * render: a capitalized binding assigned from a CALL is what
 * `react-hooks/static-components` reads as "a component defined in render", and
 * it is right to — the record makes the icon a value the row looks up rather
 * than one it appears to mint.
 */
export const NOTIFICATION_ICONS: Record<NotificationKind, LucideIcon> = {
  'step-up.remote-refused': ShieldAlert,
  'ask.pending': ShieldQuestion,
  'schedule.parked': Clock,
  // The same mark: it is the same thing, a schedule, live this time.
  'schedule.armed_by_agent': Clock,
  // Reserved: a capability approval keeps its history in the `approvals` table,
  // so no row of this kind is ever stored today (DOR-1570). The entry exists
  // because this record is exhaustive over `NotificationKind` — which is what
  // makes a future emitter a compile error here rather than a blank icon.
  'approval.pending': ShieldQuestion,
  'session.error': CircleAlert,
  'turn.completed': CheckCircle2,
  // A reply a restart cut, or a start it lost (spec `turns-survive-restarts` §7.4).
  'turn.restarted': RotateCcw,
  'run.completed': CheckCircle2,
  'dm.received': MessageSquare,
  'mention.received': MessageSquare,
  'agent.note': Bell,
  'dead-letter.created': Mail,
  'agent.unreachable': WifiOff,
  'signin.required': LogIn,
  'update.installed': Download,
  'report.daily': Sparkles,
  'account.limited': Hourglass,
  'account.reset': RotateCcw,
  'credits.refused': CircleAlert,
  // The mark the right panel's header already uses for extensions (DOR-2517).
  'extension.approval': Puzzle,
  // Something an extension asks a person (spec `flow-multiproject` §7): a
  // question, whoever raised it.
  'extension.decision': MessageCircleQuestion,
  // An extension that stopped on its own, restarted or left off (DOR-4785).
  'extension.stopped': Puzzle,
  // A chat a mini app started that never ran (DOR-5232).
  'extension.work_not_started': Puzzle,
  // A watcher's wake that never reached its chat (spec `one-wake-and-watchers` §5.4).
  'wake.expired': Puzzle,
  // Someone asked to take over a community this person owns (DOR-2543).
  'community.owner-replacement': TriangleAlert,
  'community.teammate-limit': CircleAlert,
  'community.teammate-limits-reset': CircleAlert,
  // The monthly spend limit on paid app actions (DOR-4204 PR 2).
  'spending.near-limit': Coins,
  'spending.limit-reached': Coins,
  'spending.meter-reset': CircleAlert,
  'heartbeat.credits-offer': Sparkles,
  // An agent handed a person the Agent browser (DOR-3218).
  'browser.handoff': Hand,
  // An agent's high-risk action in a connected app, waiting or done.
  'connector.destructive_pending': Hourglass,
  'connector.destructive_executed': CheckCircle2,
  // One agent took another agent's access to an app away (agent-grant-autonomy).
  'connector.access_narrowed': Bell,
  'connector.write_available': Bell,
  // A global MCP server added a tool an agent already allows wholesale (DOR-4118).
  'mcp-server.tool_added': Bell,
  // A saved MCP server's name is one of DorkOS's own, so no agent gets it (DOR-4262).
  'mcp-server.reserved_name': ShieldAlert,
  // A browser this computer had never seen used chat from the web (DOR-2946).
  'web.new_device': MonitorSmartphone,
  // A second copy of a computer dialled its home and was turned away (W7).
  'computer.duplicate': ShieldAlert,
  // A passkey or authenticator app was added to the owner's account (DOR-3647).
  'signin.check_added': KeyRound,
  // One was removed (DOR-3647).
  'signin.check_removed': KeyRound,
  // Files in an agent's folder whose names say they are secrets (DOR-3292).
  'agent.secret_files': ShieldAlert,
  // An agent's folder allow list too long for its approval card (DOR-4455).
  'agent.folder_rules_too_long': ShieldAlert,
  // Programs from before programs existed still reach all chats (DOR-5313).
  'program.carried_over': KeyRound,
  // Which programs have files is the owner's choice, made in Settings.
  'program.files_unset': KeyRound,
  'program.own_chats_files': KeyRound,
  'shell.check_down': ShieldAlert,
  'report.undelivered': MailX,
  // An agent moved or dropped a promise it made to the person (DOR-3034).
  'todo.changed': CalendarClock,
  // A Claude folder's sign-in is new or changed (DOR-3245).
  'account.signin_review': UserRoundCheck,
  // The install's id file is missing, so some agents and connections pause (DOR-5604).
  'install.id_missing': KeyRound,
  'marketplace.security_update': ShieldAlert,
  'marketplace.updates_available': Download,
};

/** How loudly a notification draws. */
export type NotificationTone = 'error' | 'warning' | 'neutral';

/**
 * How loudly a notification draws.
 *
 * Read off the TIER, not the kind, because the tier is the one knob the registry
 * says decides loudness — and it is the only place `run.completed` says whether
 * this particular run failed. A quiet row is drawn as news, never as an alarm.
 *
 * @param notification - The row.
 */
export function notificationTone(notification: NotificationDTO): NotificationTone {
  if (notification.tier === 'blocking') return 'error';
  if (notification.tier === 'notable') return 'warning';
  return 'neutral';
}

/**
 * A run that ended badly reads as an error even though its tier is only
 * `notable`.
 *
 * The one place tone and tier part company, and it is deliberate:
 * `run.completed` carries every outcome under one kind, and `notable` is
 * exactly how the registry spells "this one did not work" (a success is
 * `quiet`). See the registry entry.
 *
 * Two outcomes answer yes, not one. A run that FAILED, and — since DOR-2101,
 * widened by DOR-3123 — a run that NEEDS ATTENTION, refused a tool it reached
 * for because nobody was there to approve it. Such a run earning attention is
 * the point: a schedule that quietly does not do its job every night is the
 * one thing a person cannot notice for themselves.
 *
 * **What this function must NOT be used for is saying which of the two it
 * was.** The DTO carries kind and tier and no status, so this cannot tell
 * them apart.
 *
 * Both draw in the error tone, on the row and in the detail sheet it opens:
 * from the person's side a run that did not do its job has failed them
 * (DOR-3123). The row only has kind and tier, and it uses them for one thing —
 * "this one wants a look". The sheet has the RUN, so it reads `run.status` and
 * says which outcome it was (`runVerdict` in `features/dashboard-attention`),
 * as the row's own title already does.
 *
 * No status was denormalized onto the notification to close the gap, and that
 * is the choice rather than an omission: the run row is the ground truth, the
 * sheet already reads it, and a copy on the notification would be a second
 * home for the same fact and a second thing to go stale.
 *
 * @param notification - The row.
 */
export function isFailedRun(notification: NotificationDTO): boolean {
  return notification.kind === 'run.completed' && notification.tier === 'notable';
}

/**
 * The tone a ROW draws in, folding {@link isFailedRun} over {@link notificationTone}.
 *
 * Every drawer of a row wants this composite, not the tier reading alone —
 * `InboxRow` did the same two-line fold inline, and the burst-coalescing fold
 * needs the identical answer to decide whether two adjacent rows are the same
 * story (see `features/inbox/lib/group-activity-rows`). One function so the
 * two can never drift apart.
 *
 * @param notification - The row.
 */
export function notificationRowTone(notification: NotificationDTO): NotificationTone {
  // Waiting on the person, but nothing went wrong: an agent narrowed access on
  // purpose, and Undo is right there. Muted ink, not an error's red.
  if (notification.kind === 'connector.access_narrowed') return 'neutral';
  // Chats run again on the saved key: news about what they cost, not a failure.
  if (notification.clearedBy === 'key') return 'neutral';
  return isFailedRun(notification) ? 'error' : notificationTone(notification);
}

/**
 * Kinds a burst can actually form around.
 *
 * Verified against every server emitter under
 * `apps/server/src/services/notifications/emitters/` (and the one inline
 * `notify()` call in `apps/server/src/index.ts` for `dead-letter.created`).
 * `update.installed` and `report.daily` are excluded structurally — their
 * payload TYPE carries no `agentId` field at all, optional or otherwise, so
 * {@link groupActivityRows} (which requires an `agentId` to fold rows at all)
 * can never build a group of them.
 *
 * `ask.pending`, `session.error` and `dead-letter.created` are excluded
 * DESPITE now carrying `agentId` (DOR-1408 wired all three): grouping is a
 * separate decision from attribution, made here and not automatically earned
 * by a payload field. The first two are drawn in the `error` tone regardless
 * (`notificationRowTone`), so `InboxRow` never draws a face for them either —
 * folding three of a kind that never shows a face into "Alpha Bot hit 3
 * errors" would trade the ability to scan each one for a summary line, which
 * is the wrong trade for the loudest tier the registry has. `dead-letter.created`
 * DOES draw a face when its sender resolves (`quiet`/`neutral` tone), but
 * stays out of the grouping list on its own, smaller-volume merits — nothing
 * here forces it to stay excluded going forward.
 *
 * Not inferred from the payload TYPE's `agentId?: string` for exactly this
 * reason: a kind gaining the field is attribution, not an automatic license
 * to summarize its rows. A named list, checked against behaviour AND product
 * intent, is the only honest source of truth here.
 */
const GROUPABLE_KINDS = [
  'schedule.parked',
  'turn.completed',
  'run.completed',
  'dm.received',
  'mention.received',
  'agent.note',
  'agent.unreachable',
] as const;

/** A kind whose rows can fold into a burst — see {@link GROUPABLE_KINDS}. */
export type GroupableNotificationKind = (typeof GROUPABLE_KINDS)[number];

/**
 * Whether a kind can ever head a burst.
 *
 * A type guard, not a cast: `groupActivityRows` narrows a notification's
 * `kind` through this before it ever reaches {@link notificationBurstVerb},
 * so a future emitter that starts setting `agentId` on a kind not yet listed
 * here degrades to "stays ungrouped" rather than throwing the moment three of
 * them land.
 *
 * @param kind - The kind to test.
 */
export function isGroupableKind(kind: NotificationKind): kind is GroupableNotificationKind {
  return (GROUPABLE_KINDS as readonly NotificationKind[]).includes(kind);
}

/**
 * The phrase a burst of `count` consecutive same-agent, same-kind rows reads
 * as once collapsed — "finished 4 runs", not the singular row's own title,
 * because the individual titles ("alpha finished") do not compose past one.
 *
 * Exhaustive over {@link GroupableNotificationKind} by construction (a
 * `Record` over that union, not a fallback default): a groupable kind added
 * without an entry here is a type error at this file, not a blank group
 * header at runtime.
 *
 * @param kind - The shared kind every row in the burst carries.
 * @param count - How many rows collapsed into it. Every phrase below is
 *   hard-plural ("4 runs") because the fold that builds a burst
 *   (`features/inbox/lib/group-activity-rows`) never calls this below its own
 *   three-row threshold — the grammar leans on that invariant, it does not
 *   duck it.
 */
export function notificationBurstVerb(kind: GroupableNotificationKind, count: number): string {
  return BURST_VERB[kind](count);
}

/** The verb phrase per groupable kind that {@link notificationBurstVerb} looks up. */
const BURST_VERB: Record<GroupableNotificationKind, (count: number) => string> = {
  'schedule.parked': (n) => `proposed ${n} scheduled tasks`,
  'turn.completed': (n) => `finished ${n} turns`,
  'run.completed': (n) => `finished ${n} runs`,
  'dm.received': (n) => `sent ${n} messages`,
  'mention.received': (n) => `mentioned you ${n} times`,
  'agent.note': (n) => `left ${n} notes`,
  'agent.unreachable': (n) => `went offline ${n} times`,
};

/**
 * Where clicking a notification goes.
 *
 * Three of these land on home's detail sheets rather than on a page, and that is
 * the contract this had to preserve: `/?detail=failed-run&itemId=…` and its two
 * siblings are addresses people have pasted to each other since long before the
 * Inbox existed, and they still open the same sheet.
 *
 * **The one that could not be preserved is a dead letter's.** That sheet is keyed
 * by the aggregated `source::reason` GROUP, while a notification's subject is the
 * single relay MESSAGE that failed — the group key is not derivable from it. So a
 * dead-letter row opens the Relay page, which lists every group in full, rather
 * than a sheet that would greet it with "this item has been resolved".
 *
 * Returns `null` for a notification with nowhere to go (an update record), and
 * the row then draws as text rather than as a dead button.
 *
 * @param notification - The row that was clicked.
 */
export function notificationLink(notification: NotificationDTO): NotificationLink | null {
  const { subject, kind, sessionId } = notification;

  if (
    kind === 'step-up.remote-refused' ||
    kind === 'signin.check_added' ||
    kind === 'signin.check_removed' ||
    // Programs live in Settings → Login & security (DOR-5313).
    kind === 'program.carried_over' ||
    kind === 'program.files_unset' ||
    kind === 'program.own_chats_files'
  )
    return { ...appRoutes.home(), search: { settings: 'security' } };
  if (kind === 'agent.unreachable') {
    return { ...appRoutes.home(), search: { detail: 'offline-agent', itemId: subject.id } };
  }
  if (kind === 'dead-letter.created') {
    return { ...appRoutes.connections(), search: {} };
  }
  if (kind === 'signin.required') {
    // Settings → Runtimes, which is where signing in again actually happens —
    // the same destination the chat's own "Fix sign-in" button opens
    // (`features/chat/ui/message/ErrorMessageBlock.tsx`). Its subject type is
    // `system`, so without this the switch below would send it nowhere and the
    // one row in the inbox that has something to DO would draw as plain text.
    return { ...appRoutes.home(), search: { settings: RUNTIMES_SETTINGS_TAB } };
  }
  if (kind === 'extension.approval' || kind === 'extension.stopped') {
    // Settings → Extensions, where the same extension's card can turn it on —
    // the same place its phone-free arrival deep-links to
    // (`standingDeepLink` in the server's `escalation-service.ts`). An
    // extension that stopped on its own shows why on that card (DOR-4785).
    return { ...appRoutes.home(), search: { settings: EXTENSIONS_SETTINGS_TAB } };
  }
  if (kind === 'account.signin_review') {
    // Settings → Runtimes, where the person confirms or keeps the sign-in.
    return { ...appRoutes.home(), search: { settings: RUNTIMES_SETTINGS_TAB } };
  }
  if (kind === 'web.new_device') {
    // Where the owner pauses chat from the web if it wasn't them.
    return { ...appRoutes.home(), search: { settings: ACCOUNT_SETTINGS_TAB } };
  }
  if (
    kind === 'spending.near-limit' ||
    kind === 'spending.limit-reached' ||
    kind === 'spending.meter-reset'
  ) {
    // Connections at Spending, where the monthly limit is set (DOR-4204 PR 2).
    // At the limit, the cursor waits in the field: raising it is the way on.
    return {
      ...appRoutes.connections(),
      search: { section: kind === 'spending.limit-reached' ? 'spending-limit' : 'spending' },
    };
  }
  if (kind === 'marketplace.security_update' || kind === 'marketplace.updates_available') {
    // Marketplace, where installed packages are updated (DOR-3069, DOR-3829).
    return { ...appRoutes.marketplace(), search: {} };
  }
  if (kind === 'heartbeat.credits-offer') {
    // The offer's card is on every agent's Heartbeat page; the team is where
    // those agents are.
    return { ...appRoutes.team(), search: {} };
  }
  if (kind === 'community.teammate-limits-reset') {
    // Not about one space: the channels page, where each space's agents panel sets its limit.
    return { ...appRoutes.channels(), search: {} };
  }
  if (kind === 'community.owner-replacement' || kind === 'community.teammate-limit') {
    // The subject is the owner's connection ref: the community's own page, where the banner
    // says what is happening and opens the community to keep ownership, and where the
    // agents panel sets teammates' monthly limit (DOR-2956).
    return { ...appRoutes.channels(), search: { community: subject.id } };
  }
  if (kind === 'connector.destructive_pending' || kind === 'connector.destructive_executed') {
    // A held action still waiting opens the Inbox on its own row, where Cancel
    // is: the same place its phone push and desktop banner open. Once it ended,
    // the chat the agent asked from.
    if (notification.actions?.some((action) => action.id === 'cancel')) {
      return { ...appRoutes.home(), search: { inbox: subject.id } };
    }
    return sessionId === undefined ? null : toSession({ session: sessionId });
  }
  if (kind === 'connector.write_available') {
    return { ...appRoutes.connections(), search: { app: subject.id } };
  }
  if (kind === 'connector.access_narrowed') {
    // Who can use which app, where the change shows and can be put back.
    return { ...appRoutes.connections(), search: {} };
  }
  if (kind === 'agent.secret_files' || kind === 'agent.folder_rules_too_long') {
    // The agent's own Permissions page, where its rules and the line about
    // files in its folder sit, rather than the whole Team (DOR-3292). The
    // same page for folder rules too long to approve (DOR-4455): the agent's
    // own permissions, while the body names the files that hold the rules.
    return { ...appRoutes.team(), search: { profile: subject.id, profilePage: 'permissions' } };
  }
  if (kind === 'mcp-server.tool_added' || kind === 'mcp-server.reserved_name') {
    // The server's sheet, where the new tool and who uses it without asking
    // show, with Undo (DOR-4118), or why no agent gets it, with the way to
    // rename it (DOR-4262). The subject is `mcp-server:{name}`.
    const server = subject.id.replace(/^mcp-server:/, '');
    return { ...appRoutes.connections(), search: { tab: 'mcp', mcpServer: server } };
  }
  // An extension's decision history row carries no link of its own (the
  // title and body say what happened); "Watch" on the row opens its chat.
  if (kind === 'update.installed' || kind === 'report.daily' || kind === 'extension.decision') {
    return null;
  }

  switch (subject.type) {
    case 'session':
      return toSession({ session: subject.id });
    case 'run':
      return { ...appRoutes.home(), search: { detail: 'failed-run', itemId: subject.id } };
    case 'task':
      return {
        ...appRoutes.tasks(),
        search:
          kind === 'schedule.armed_by_agent' || kind === 'run.completed'
            ? { schedule: subject.id }
            : {},
      };
    case 'room':
      // `?id=`, which is how every other link to a room is spelled — the route
      // carries a room's identity as a search param, not a path segment.
      return { ...appRoutes.channels(), search: { id: subject.id } };
    case 'agent':
      // An agent's note is about a conversation when it had one, and about the
      // agent otherwise. The session is the more useful of the two: it is where
      // the note came from and where an answer would go.
      return sessionId === undefined
        ? { ...appRoutes.team(), search: {} }
        : toSession({ session: sessionId });
    default:
      return null;
  }
}
