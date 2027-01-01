/**
 * The notification vocabulary — the one place a message to the operator is
 * named, tiered, and shaped (spec `notification-system`, ADR 260819-234827).
 *
 * Every user-facing message is exactly one of four KINDS. Two of them live here:
 * **Attention** (a standing condition — something is stopped and waiting on a
 * person) and **Activity** (an event — something happened). The other two,
 * Suggestion (the product talking) and Feedback (a response to the operator's
 * own action), have their own homes and never become notifications.
 *
 * Both kinds carry a TIER, which is the only knob that decides loudness:
 * `blocking` (the only tier that may escalate or make sound), `notable` (an OS
 * notification while the operator is away, silent), `quiet` (history and unread
 * weight, never an OS notification, never a sound).
 *
 * Nothing here carries transcript content, tool inputs, or credentials: a
 * notification is a title, a short body, and enough ids to open the thing it is
 * about. That is deliberate — these payloads ride SSE and, later, out-of-app
 * channels the operator does not control.
 *
 * @module shared/notification-schemas
 */
import { z } from 'zod';
import { extendZodWithOpenApiOnce } from './zod-openapi.js';
import { nextCursorOutput, pageCursorInput, pageLimitInput, retiredPageParam } from './paging.js';

extendZodWithOpenApiOnce();

/**
 * How loud a notification is allowed to be.
 *
 * Plain words on purpose: a contributor picking a tier should not have to
 * translate a platform's vocabulary first. "Critical" is reserved for a future
 * destructive-action case and deliberately has no member here.
 */
export const NOTIFICATION_TIERS = ['blocking', 'notable', 'quiet'] as const;

/** How loud a notification is allowed to be. */
export const NotificationTierSchema = z.enum(NOTIFICATION_TIERS).openapi('NotificationTier');

/** How loud a notification is allowed to be. */
export type NotificationTier = (typeof NOTIFICATION_TIERS)[number];

/**
 * Every kind of notification DorkOS can raise. A closed set on purpose.
 *
 * A closed enum is what makes tier, storage and channel policy reviewable
 * properties of a kind rather than a per-call-site choice: adding a way to
 * interrupt somebody means adding a member here and a registry entry beside it,
 * which is a diff a reviewer can see.
 *
 * Dot-notation `subject.verb`, matching the activity log's event types.
 */
export const NOTIFICATION_KINDS = [
  /** Five wrong passwords dropped a remote request's confirmation. */
  'step-up.remote-refused',
  /** An agent is stopped, waiting on a person to answer. Standing. */
  'ask.pending',
  /** An agent proposed a schedule that only a person can approve. Standing. */
  'schedule.parked',
  /**
   * One of our agents made a schedule and it runs without asking, because the
   * install is Trusted (ADR 261006-225605). An event, with Pause and Open.
   */
  'schedule.armed_by_agent',
  /** An agent asked to do something irreversible and is waiting on a yes. Standing. */
  'approval.pending',
  /** A session hit an error and stopped. Standing, per error episode. */
  'session.error',
  /** A turn finished. */
  'turn.completed',
  /** A scheduled task run finished. */
  'run.completed',
  /** A direct message arrived. */
  'dm.received',
  /** Somebody mentioned the operator in a room. */
  'mention.received',
  /** An agent said something to the operator on its own initiative. */
  'agent.note',
  /** A relay message could not be delivered. */
  'dead-letter.created',
  /** An agent stopped answering. */
  'agent.unreachable',
  /**
   * A runtime's sign-in stopped working, so nothing can run on it. Standing,
   * per sign-in episode — it ends at the next turn on that runtime that gets
   * through.
   */
  'signin.required',
  /** DorkOS is running a version it was not running before. */
  'update.installed',
  /** The daily digest. */
  'report.daily',
  /** A Claude account hit a hard usage limit; one per account, window and reset. */
  'account.limited',
  /**
   * A Claude account's usage reset, confirmed by a reading, while sessions
   * waited on it; one per account and reset.
   */
  'account.reset',
  /**
   * A turn chose DorkOS credits and could not have them, so nothing was sent
   * (ADR 261001-000811). Raised for every such turn, a scheduled task's or a
   * room's as much as a chat's, so a refused turn nobody was watching is never
   * silent; one per runtime and reason an hour.
   */
  'credits.refused',
  /**
   * An installed extension is waiting for a person to let it run (DOR-2517).
   * Standing, per copy and version; `notable`, so it never reaches a phone.
   */
  'extension.approval',
  /**
   * An extension asks a person something through `ctx.inbox` (spec
   * `flow-multiproject` §7). Standing, one per extension and key; `blocking`,
   * so it may reach a phone, with generic push text.
   */
  'extension.decision',
  /**
   * An extension that runs separately stopped on its own: it hung, crashed or ran out of memory
   * (DOR-4785). One row per app an hour while DorkOS restarts it, and one more when DorkOS
   * leaves it off, with a Restart. Quiet while restarting, notable when off; relay never,
   * so it never reaches a phone.
   */
  'extension.stopped',
  /**
   * A chat a mini app started (`api.startWork`, `ctx.sessions.start`) was answered and then
   * never ran: the launch refused it after the answer (the account rule, a paused agent, its
   * folder) or it kept failing to start (spec `turns-survive-restarts` §3.1, DOR-5232). One
   * row per start; notable; relay never.
   */
  'extension.work_not_started',
  /**
   * DorkOS restarted during a chat's reply, or before a turn could start (spec
   * `turns-survive-restarts` §7.3, §7.4, DOR-5161): the reply is being picked
   * back up, or it stopped and why. One row per run; notable; relay never.
   */
  'turn.restarted',
  /**
   * A watcher's wake waited past its seven days and never reached its chat (spec
   * `one-wake-and-watchers` §5.4, DOR-3563). One row per fire; notable; relay never.
   */
  'wake.expired',
  /**
   * Someone asked the host to make someone else the owner of a community this person owns, or
   * that request completed (DOR-2543). One per request and phase.
   */
  'community.owner-replacement',
  /**
   * Turns teammates started in a space this person connected reached the monthly limit they set
   * for it (DOR-2956). Once per space and month.
   */
  'community.teammate-limit',
  /**
   * The saved teammate limits couldn't be read and were set aside, so they need setting again
   * (DOR-2956). Once per reset.
   */
  'community.teammate-limits-reset',
  /**
   * Agents used 80% of this month's spend limit on paid app actions (DOR-4204 PR 2). Once per
   * month and limit.
   */
  'spending.near-limit',
  /** Agents reached this month's spend limit; paid actions stop (DOR-4204 PR 2). */
  'spending.limit-reached',
  /** This month's spend meter couldn't be read; paid actions ask (DOR-4204 PR 2). */
  'spending.meter-reset',
  /**
   * An agent handed the Agent browser to a person and stopped (DOR-3218). One row per
   * handoff, with no buttons: it's the only word a phone gets, and the live card answers it.
   */
  'browser.handoff',
  /**
   * The one-time offer to run agents' cheap checks on DorkOS credits (spec
   * `heartbeats` §6.3). Raised once per computer, while nobody has answered.
   */
  'heartbeat.credits-offer',
  /**
   * An agent's irreversible action in a connected app is waiting out its
   * 60-second cancel window (spec `trusted-by-default-flip` §5.6). Anyone but
   * that agent may cancel it. A second row of this kind says how a cancelled or
   * dropped one ended.
   */
  'connector.destructive_pending',
  /** A held connected-app action ran when its cancel window ended. */
  'connector.destructive_executed',
  /**
   * One agent took another agent's access to a connected app away (spec
   * `agent-grant-autonomy`, Security G2). The person can undo it in one tap.
   */
  'connector.access_narrowed',
  'connector.write_available',
  /**
   * A global MCP server added a tool that an agent may use without asking,
   * because it allows every tool on that server (DOR-4118). Once per tool.
   */
  'mcp-server.tool_added',
  /**
   * A saved global MCP server's name is one of DorkOS's own, so no agent gets
   * its tools (DOR-4262). Once per server, said at startup.
   */
  'mcp-server.reserved_name',
  /**
   * A browser this computer had never seen used chat from the web here, over
   * the owner's hub (spec `everything-is-a-space` step B3). Once per browser.
   */
  'web.new_device',
  /** A second copy of a computer dialled its home while the first was connected (W7). */
  'computer.duplicate',
  /**
   * A passkey or authenticator app was added to the owner's account, so it
   * now proves a sign-in from another device (DOR-3647).
   */
  'signin.check_added',
  /** A passkey or authenticator app was removed from the owner's account (DOR-3647). */
  'signin.check_removed',
  /**
   * An agent's folder holds files whose names say they are secrets, which no
   * rule keeps that agent from reading (DOR-3292). Names only, never contents;
   * once per set of files.
   */
  'agent.secret_files',
  /** An agent's folder allow list is too long for its card, so it never applies (DOR-4455). */
  'agent.folder_rules_too_long',
  /**
   * Programs (API keys) from before programs existed still reach all chats at
   * the lowest level (DOR-5313). One standing notice, closed once each is set.
   */
  'program.carried_over',
  /**
   * Programs (API keys) that read all chats and whose Files on this computer was
   * never set. One standing notice, closed once each is set.
   */
  'program.files_unset',
  /** Said once: programs set to Its own chats can't add a folder as an agent. */
  'program.own_chats_files',
  /**
   * A Claude account folder holds a sign-in DorkOS has not seen there before,
   * or a different one than it had (DOR-3245). Nothing pauses: DorkOS just
   * stops picking that folder on its own until the person confirms it.
   */
  'account.signin_review',
  /**
   * DorkOS's check on agents' shell commands can't start (DOR-3300), so at Full the shell has
   * stopped and below it every command asks. Standing until a child starts again; a person can
   * end it by restarting.
   */
  'shell.check_down',
  /** A spin-off report never reached the chat that started it (DOR-3561). */
  'report.undelivered',
  /** A promise to a person moved or dropped (DOR-3034), or a to-do's run ended open (DOR-5703). */
  'todo.changed',
  /**
   * This install's id file is missing or can't be read after agents were folded from it
   * (DOR-5604), so the fold is off and some agents and connections are paused until it is back.
   */
  'install.id_missing',
  /** A release a marketplace marks as a security fix is on offer for an installed package (DOR-3069). */
  'marketplace.security_update',
  /** The background check found new versions of installed packages (DOR-3829). */
  'marketplace.updates_available',
] as const;

/** What the app shows about DorkOS's check on agents' shell commands (DOR-3300). */
export interface ShellCheckStatus {
  /** The check can't start, and the person has been told. */
  down: boolean;
  /** Whether the command that found it down ran at Full. */
  full: boolean;
  /** A restart was tried and it is still down, so a person may go on without it. */
  canContinue: boolean;
  /** A person chose to go on without it, until restart. */
  continuing: boolean;
}

/** Every kind of notification DorkOS can raise. */
export const NotificationKindSchema = z.enum(NOTIFICATION_KINDS).openapi('NotificationKind');

/** Every kind of notification DorkOS can raise. */
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

/**
 * What a notification is about — the thing a surface opens when it is clicked.
 *
 * Distinct from `agentId`/`sessionId`/`roomId`, which are LENS keys: a run
 * notification's subject is the run, and its `agentId` is what makes it show up
 * in that agent's notification list.
 */
export const NOTIFICATION_SUBJECT_TYPES = [
  'session',
  'task',
  'run',
  'room',
  'agent',
  'system',
] as const;

/** What a notification is about. */
export const NotificationSubjectTypeSchema = z
  .enum(NOTIFICATION_SUBJECT_TYPES)
  .openapi('NotificationSubjectType');

/** What a notification is about. */
export type NotificationSubjectType = (typeof NOTIFICATION_SUBJECT_TYPES)[number];

/** The thing a notification is about, and its id. */
export const NotificationSubjectSchema = z
  .object({
    type: NotificationSubjectTypeSchema,
    /** Id of the subject within its type. Never empty. */
    id: z.string().min(1),
  })
  .openapi('NotificationSubject');

/** The thing a notification is about, and its id. */
export type NotificationSubject = z.infer<typeof NotificationSubjectSchema>;

/**
 * How a standing condition ended.
 *
 * Standing kinds are never stored while they stand — they stay derived from the
 * domain stores that own them. This is what gets recorded when one resolves, and
 * it is the reason the history is honest: an Ask nobody answered reads `expired`
 * rather than quietly vanishing.
 */
export const NOTIFICATION_OUTCOMES = [
  /** Somebody answered the Ask. */
  'answered',
  /** Nobody answered before the park ceiling ran out. */
  'expired',
  /** The thing that was waiting went away on its own. */
  'cancelled',
  /** The operator approved the proposed schedule. */
  'approved',
  /** The operator rejected the proposed schedule. */
  'rejected',
  /** The error state ended without anybody acting on it. */
  'cleared',
  /**
   * The operator said "Not now". Nothing was removed or turned off; it is
   * only not asked about again until what it is about changes (DOR-2517).
   */
  'dismissed',
] as const;

/** How a standing condition ended. */
export const NotificationOutcomeSchema = z
  .enum(NOTIFICATION_OUTCOMES)
  .openapi('NotificationOutcome');

/** How a standing condition ended. */
export type NotificationOutcome = (typeof NOTIFICATION_OUTCOMES)[number];

/**
 * Who settled an extension's decision (spec `flow-multiproject` §7.9).
 *
 * `person`: somebody answered in DorkOS. `deadline`: the agent's pick was
 * applied when nobody answered in time. `agent` and `rule`: the extension let
 * an agent it trusts, or a setting the person chose, decide. `extension`: the
 * extension settled or withdrew it itself, or it was answered on the
 * extension's own page.
 */
export const DECISION_RESOLVED_BY = ['person', 'deadline', 'agent', 'rule', 'extension'] as const;

/** Who settled an extension's decision. */
export const DecisionResolvedBySchema = z.enum(DECISION_RESOLVED_BY).openapi('DecisionResolvedBy');

/** Who settled an extension's decision. */
export type DecisionResolvedBy = (typeof DECISION_RESOLVED_BY)[number];

/**
 * What an `extension.decision` history row carries beyond its title and body,
 * so the inbox can tell "you answered" from "decided while you were away" and
 * draw a chat to watch.
 */
export const NotificationDecisionSchema = z
  .object({
    /** The extension that raised it. */
    extensionId: z.string().min(1),
    /** Who settled it. */
    resolvedBy: DecisionResolvedBySchema,
    /** Who, in words, for `agent`, `rule` and `extension`; otherwise null. */
    resolvedByLabel: z.string().nullable(),
    /** True for a decision that was never asked (`ctx.inbox.record`). */
    recorded: z.boolean(),
    /** A chat the extension started about it, drawn as "· Watch". */
    watch: z.object({ sessionId: z.string().min(1), label: z.string().min(1) }).nullable(),
  })
  .openapi('NotificationDecision');

/** What an `extension.decision` history row carries. */
export type NotificationDecision = z.infer<typeof NotificationDecisionSchema>;

/** How a surface should draw an action button. */
export const NOTIFICATION_ACTION_STYLES = ['primary', 'danger', 'neutral'] as const;

/** How a surface should draw an action button. */
export const NotificationActionStyleSchema = z
  .enum(NOTIFICATION_ACTION_STYLES)
  .openapi('NotificationActionStyle');

/** How a surface should draw an action button. */
export type NotificationActionStyle = (typeof NOTIFICATION_ACTION_STYLES)[number];

/**
 * Something the operator can do about a notification without leaving the surface
 * that showed it.
 *
 * The action names an INTENT, not an endpoint. Every surface that offers one —
 * the inbox, a desktop banner, a Telegram button — already knows how to reach
 * the route behind an intent it supports, and one that does not simply omits the
 * button. Putting a URL here instead would mean a phone notification carrying a
 * localhost address it can never call.
 */
export const NotificationActionDTOSchema = z
  .object({
    /** Stable intent id, e.g. `approve`. Unique within one notification. */
    id: z.string().min(1),
    /** Button label, already written for a person. */
    label: z.string().min(1),
    /** How to draw it. */
    style: NotificationActionStyleSchema,
  })
  .openapi('NotificationAction');

/** Something the operator can do about a notification. */
export type NotificationActionDTO = z.infer<typeof NotificationActionDTOSchema>;

/**
 * One notification, as every surface receives it.
 *
 * The same shape whether it came off `GET /api/notifications` or the
 * `notification` SSE event, so a client stores one thing and never reconciles
 * two representations of the same row.
 */
export const NotificationDTOSchema = z
  .object({
    /** ULID. Also the pagination cursor — ULIDs sort by creation time. */
    id: z.string().min(1),
    kind: NotificationKindSchema,
    tier: NotificationTierSchema,
    subject: NotificationSubjectSchema,
    /** Agent this concerns, when there is one. The per-agent lens key. */
    agentId: z.string().optional(),
    /** Session this concerns, when there is one. The per-session lens key. */
    sessionId: z.string().optional(),
    /** Room this concerns, when there is one. */
    roomId: z.string().optional(),
    /** One line, already written for a person. */
    title: z.string().min(1),
    /** An optional second line. Never transcript content or tool input. */
    body: z.string().optional(),
    /** What the operator can do about it, if anything. */
    actions: z.array(NotificationActionDTOSchema).optional(),
    /** When it was raised. ISO 8601 UTC. */
    createdAt: z.string(),
    /** When the operator read it. Absent means unread. ISO 8601 UTC. */
    readAt: z.string().optional(),
    /**
     * When the standing condition behind it ended. ISO 8601 UTC.
     *
     * Only ever set on a history row: a stored notification for a standing kind
     * exists BECAUSE it resolved.
     */
    resolvedAt: z.string().optional(),
    /** How it ended. Set exactly when {@link resolvedAt} is. */
    outcome: NotificationOutcomeSchema.optional(),
    /** Who decided, on an `extension.decision` history row only. */
    decision: NotificationDecisionSchema.optional(),
    /**
     * Which mark a failing scheduled run's notice draws (DOR-3123), the same
     * marks the Schedules row uses: `refused` for a run that was refused a tool
     * (a padlock), `failed` for one that did not finish (a cross). Absent on
     * every other notice, which draws its kind's own icon.
     */
    mark: z.enum(['refused', 'failed']).optional(),
    /**
     * A short mono line under the body, rebuilt from the payload on read: the
     * files an `agent.secret_files` notice names, e.g. `.env · apps/web/.env.local
     * · +2 more` (DOR-3292). Paths only, never contents. Absent on every other kind.
     */
    meta: z.string().optional(),
    /**
     * `key` on a `signin.required` row a saved API key ended: chats run again, but
     * a Claude account is still signed out. Absent when the sign-in itself came back.
     */
    clearedBy: z.enum(['key']).optional(),
  })
  .openapi('Notification');

/** One notification, as every surface receives it. */
export type NotificationDTO = z.infer<typeof NotificationDTOSchema>;

/**
 * Where a notification was sent, for the delivery ledger.
 *
 * The ledger is what lets DorkOS answer "did this reach you?" per channel, which
 * is the question escalation is built on. `in_app` is a channel like any other:
 * a notification the operator saw in the cockpit is one nothing needs to get
 * louder about.
 */
export const NOTIFICATION_CHANNELS = [
  'in_app',
  'desktop',
  'browser',
  'web_push',
  'telegram',
  'slack',
  'sound',
] as const;

/** Where a notification was sent. */
export const NotificationChannelSchema = z
  .enum(NOTIFICATION_CHANNELS)
  .openapi('NotificationChannel');

/** Where a notification was sent. */
export type NotificationChannel = (typeof NOTIFICATION_CHANNELS)[number];

/**
 * Query parameters of `GET /api/notifications`.
 *
 * Filters are lens keys, not a search: the bell reads it unfiltered, an agent
 * profile reads it with `agentId`, a session view with `sessionId`.
 */
export const ListNotificationsQuerySchema = z
  .object({
    limit: pageLimitInput(),
    /**
     * The `nextCursor` of the page before; leave it out for the first page.
     *
     * Opaque. The list is newest first by id (a ULID, which sorts by creation
     * time and never changes), so two notifications raised in the same
     * millisecond are neither skipped nor repeated.
     */
    cursor: pageCursorInput,
    /** Refused: the old page key. */
    before: retiredPageParam('before'),
    agentId: z.string().optional(),
    sessionId: z.string().optional(),
    /**
     * Only these kinds — a comma-separated list, e.g. `run.completed,agent.note`.
     *
     * **A list rather than a single kind, because the surfaces that filter by
     * kind at all want several.** Home's "Recent activity" group asks for the
     * three that mean something broke; narrowing to one kind per request would
     * make it either open three requests or, worse, read the unfiltered list and
     * narrow in the client — where a page of finished turns washes the failures
     * out of the first 25 rows and whether you see one depends on having pressed
     * "Load more".
     *
     * Flat and comma-separated rather than a repeated parameter, matching
     * `ListActivityQuery.categories`: one spelling for multi-value filters
     * across the API. Unknown kinds are refused rather than dropped — silently
     * ignoring a typo answers a filter nobody asked for.
     */
    kind: z
      .string()
      .transform((value, ctx) => {
        const parts = value
          .split(',')
          .map((part) => part.trim())
          .filter((part) => part !== '');
        if (parts.length === 0) return undefined;
        const parsed = z.array(NotificationKindSchema).safeParse(parts);
        if (!parsed.success) {
          ctx.addIssue({
            code: 'custom',
            message: `Unknown notification kind in "${value}".`,
          });
          return z.NEVER;
        }
        return parsed.data;
      })
      // Outside the transform, not inside it: `.optional()` here short-circuits
      // on an absent parameter and leaves the KEY optional, where an inner
      // `.optional()` would make every caller — including every test that builds
      // a query by hand — pass `kind: undefined` explicitly.
      .optional(),
    /**
     * Only unread notifications.
     *
     * Parsed from the literal strings rather than with `z.coerce.boolean`, which
     * maps the string `'false'` to `true` and would turn "show me everything"
     * into "show me only the unread ones".
     */
    unread: z
      .enum(['true', 'false'])
      .optional()
      .transform((v) => v === 'true'),
  })
  .openapi('ListNotificationsQuery');

/** Query parameters of `GET /api/notifications`. */
export type ListNotificationsQuery = z.infer<typeof ListNotificationsQuerySchema>;

/** Response body of `GET /api/notifications`. */
export const ListNotificationsResponseSchema = z
  .object({
    notifications: z.array(NotificationDTOSchema),
    /** Pass as `cursor` for the next page. `null` when this was the last one. */
    nextCursor: nextCursorOutput,
    /**
     * How many stored notifications are unread, ignoring the filters above.
     *
     * Unfiltered on purpose: it is what the bell draws, and a bell that counted
     * only the current lens would go quiet the moment somebody opened one agent.
     */
    unreadCount: z.number().int().min(0),
  })
  .openapi('ListNotificationsResponse');

/** Response body of `GET /api/notifications`. */
export type ListNotificationsResponse = z.infer<typeof ListNotificationsResponseSchema>;

/**
 * Request body of `PATCH /api/notifications/:id` (one notification) and
 * `PATCH /api/notifications` (every unread one). Read state only moves one
 * way here, so `read` is always `true`.
 */
export const MarkNotificationsReadRequestSchema = z
  .object({ read: z.literal(true) })
  .strict()
  .openapi('MarkNotificationsReadRequest');

/** Request body of the read endpoints. */
export type MarkNotificationsReadRequest = z.infer<typeof MarkNotificationsReadRequestSchema>;

/** Response body of `PATCH /api/notifications/:id` and `PATCH /api/notifications`. */
export const MarkNotificationsReadResponseSchema = z
  .object({
    ok: z.literal(true),
    /** How many rows moved from unread to read. Zero when they already were. */
    marked: z.number().int().min(0),
    /** Unread count after the change — what the bell should now draw. */
    unreadCount: z.number().int().min(0),
  })
  .openapi('MarkNotificationsReadResponse');

/** Response body of the read endpoints. */
export type MarkNotificationsReadResponse = z.infer<typeof MarkNotificationsReadResponseSchema>;

/**
 * Payload of the global `notification` SSE event — an upsert.
 *
 * Upsert rather than "created": a standing condition that resolves is broadcast
 * again as the same id carrying `resolvedAt`, so a surface holding the row
 * replaces it instead of drawing the outcome twice.
 */
export const NotificationEventSchema = z
  .object({
    notification: NotificationDTOSchema,
  })
  .openapi('NotificationEvent');

/** Payload of the global `notification` SSE event. */
export type NotificationEvent = z.infer<typeof NotificationEventSchema>;

/**
 * Payload of the global `notification_read` SSE event.
 *
 * Read state is server-side and shared, so clearing the bell on the laptop has
 * to clear it on the phone. `all: true` means every unread row was marked, which
 * a client applies without needing the ids.
 */
export const NotificationReadEventSchema = z
  .object({
    /** Ids that were marked read. Empty when `all` is true. */
    ids: z.array(z.string()),
    /** Whether every unread notification was marked, not just {@link ids}. */
    all: z.boolean(),
    /** When they were marked. ISO 8601 UTC. */
    readAt: z.string(),
    /** Unread count after the change. */
    unreadCount: z.number().int().min(0),
  })
  .openapi('NotificationReadEvent');

/** Payload of the global `notification_read` SSE event. */
export type NotificationReadEvent = z.infer<typeof NotificationReadEventSchema>;

// ---------------------------------------------------------------------------
// Standing conditions on the wire — the arrival signal the periphery needs
// (DOR-1570)
// ---------------------------------------------------------------------------

/**
 * Payload of the global `standing_pending` SSE event: something just started
 * waiting on a person.
 *
 * This event exists because a standing kind writes NO row while it stands (ADR
 * 260819-234828), so nothing goes out on the `notification` channel until it
 * ends — which left every surface outside the React app blind to the one tier
 * that is allowed to interrupt. A parked schedule and a pending capability
 * approval could both sit their whole life with no signal on the desktop shell
 * at all (DOR-1570).
 *
 * It carries what a banner needs and nothing else: a title, a short body, and a
 * route. Never transcript content, tool input, or the arguments of the action
 * being approved — this rides to a lock screen.
 *
 * An Ask (`ask.pending`) is deliberately NOT announced here: it already has
 * `interaction_pending`, which names the interaction a banner's Allow/Deny
 * buttons answer, and a second arrival event for it would be two banners for
 * one condition.
 */
export const StandingPendingEventSchema = z
  .object({
    /** Which standing kind began standing. */
    kind: NotificationKindSchema,
    /**
     * The condition's identity — the raising kind's registry `dedupeKey`.
     *
     * The same string the escalation ladder files its timer under and that
     * `standing_resolved` names, so a surface can retire the right banner
     * without knowing anything about the kind's own payload.
     */
    subjectKey: z.string().min(1),
    /** How loud it is allowed to be. Always `blocking` today. */
    tier: NotificationTierSchema,
    /** One line, already written for a person. */
    title: z.string().min(1),
    /** An optional second line. */
    body: z.string().optional(),
    /** The client route that opens the thing to decide. */
    deepLink: z.string().min(1),
    /** When it started standing. ISO 8601 UTC. */
    since: z.string(),
    /**
     * When this condition stops being answerable on its own, ISO 8601 UTC —
     * present only for a kind that expires WITHOUT anybody acting.
     *
     * A capability approval carries one (its two-hour decision window). This is
     * the one ending the server never announces by itself: expiry is enforced
     * lazily, when a token is presented, so an approval nobody answered and no
     * agent retried produces no `standing_resolved` at all (DOR-1570 review).
     * A surface that drew a banner from the arrival therefore has to retire it
     * on this deadline itself, exactly as the React app's `usePendingApprovals`
     * does — otherwise the banner lingers with nothing behind it. A parked
     * schedule has no expiry and omits this; it resolves only by a decision or
     * a removal, both of which DO announce.
     */
    expiresAt: z.string().optional(),
  })
  .openapi('StandingPendingEvent');

/** Payload of the global `standing_pending` SSE event. */
export type StandingPendingEvent = z.infer<typeof StandingPendingEventSchema>;

/**
 * Payload of the global `standing_resolved` SSE event: the condition ended,
 * however it ended.
 *
 * Says only WHICH condition, because that is all a surface needs to retire what
 * it drew. Why it ended is the history row's job.
 */
export const StandingResolvedEventSchema = z
  .object({
    /** Which standing kind ended. */
    kind: NotificationKindSchema,
    /** The condition's identity — the same `subjectKey` its arrival carried. */
    subjectKey: z.string().min(1),
    /** When it ended. ISO 8601 UTC. */
    resolvedAt: z.string(),
  })
  .openapi('StandingResolvedEvent');

/** Payload of the global `standing_resolved` SSE event. */
export type StandingResolvedEvent = z.infer<typeof StandingResolvedEventSchema>;

// ---------------------------------------------------------------------------
// Web push — the leg that reaches a browser DorkOS is not open in
// (spec `notification-system` task 4.3, ADR 260819-234829)
// ---------------------------------------------------------------------------

/**
 * The keys a browser hands over so DorkOS can encrypt a push to it.
 *
 * Produced by `PushManager.subscribe()` and meaningless anywhere else — they are
 * the browser's half of the message encryption, not credentials for anything.
 */
export const PushSubscriptionKeysSchema = z
  .object({
    /** The browser's public key for this subscription. */
    p256dh: z.string().min(1),
    /** The shared auth secret for this subscription. */
    auth: z.string().min(1),
  })
  .openapi('PushSubscriptionKeys');

/** The keys a browser hands over so DorkOS can encrypt a push to it. */
export type PushSubscriptionKeys = z.infer<typeof PushSubscriptionKeysSchema>;

/**
 * What a browser sends to say "push to me here".
 *
 * Exactly the shape `PushSubscription.toJSON()` produces, minus the fields
 * nothing here reads, so the client can hand it over without reshaping.
 */
export const RegisterPushSubscriptionRequestSchema = z
  .object({
    /**
     * The push service URL that reaches this browser.
     *
     * A capability: anybody holding it can push to that browser. It is stored on
     * this machine, is the row's unique key, and is never returned by any route.
     */
    endpoint: z.string().url(),
    keys: PushSubscriptionKeysSchema,
  })
  .openapi('RegisterPushSubscriptionRequest');

/** What a browser sends to say "push to me here". */
export type RegisterPushSubscriptionRequest = z.infer<typeof RegisterPushSubscriptionRequestSchema>;

/**
 * One subscribed browser, as Settings lists it.
 *
 * **No endpoint, deliberately.** The endpoint is a capability URL, and a device
 * list is a screen — it needs to tell one browser from another, not to be able
 * to push to them. `service` is the push service's own hostname, which is what
 * actually distinguishes one browser from another for a person reading the list.
 */
export const PushSubscriptionDTOSchema = z
  .object({
    /** ULID. What "remove this device" names. */
    id: z.string().min(1),
    /** The push service's hostname, e.g. `web.push.apple.com`. */
    service: z.string(),
    /** When this browser subscribed. ISO 8601 UTC. */
    createdAt: z.string(),
    /** When a push to it last succeeded. ISO 8601 UTC. */
    lastSeenAt: z.string(),
  })
  .openapi('PushSubscriptionDTO');

/** One subscribed browser, as Settings lists it. */
export type PushSubscriptionDTO = z.infer<typeof PushSubscriptionDTOSchema>;

/** Response body of `GET /api/push/subscriptions`: one page, newest first. */
export const ListPushSubscriptionsResponseSchema = z
  .object({
    subscriptions: z.array(PushSubscriptionDTOSchema),
    nextCursor: nextCursorOutput,
  })
  .openapi('ListPushSubscriptionsResponse');

/** Response body of `GET /api/push/subscriptions`. */
export type ListPushSubscriptionsResponse = z.infer<typeof ListPushSubscriptionsResponseSchema>;

/** Response body of `POST /api/push/subscriptions`. */
export const RegisterPushSubscriptionResponseSchema = z
  .object({
    ok: z.literal(true),
    /** The row this browser now is, new or refreshed. */
    subscription: PushSubscriptionDTOSchema,
  })
  .openapi('RegisterPushSubscriptionResponse');

/** Response body of `POST /api/push/subscriptions`. */
export type RegisterPushSubscriptionResponse = z.infer<
  typeof RegisterPushSubscriptionResponseSchema
>;

/** Response body of `DELETE /api/push/subscriptions/:id`. */
export const DeletePushSubscriptionResponseSchema = z
  .object({
    ok: z.literal(true),
    /** How many rows went away — 0 when it was already gone. */
    removed: z.number().int().min(0),
  })
  .openapi('DeletePushSubscriptionResponse');

/** Response body of `DELETE /api/push/subscriptions/:id`. */
export type DeletePushSubscriptionResponse = z.infer<typeof DeletePushSubscriptionResponseSchema>;

/**
 * Response body of `GET /api/push/vapid-public-key`.
 *
 * `key: null` means this install cannot do web push at all — the keypair could
 * not be created or read. The client shows that as "not available here" rather
 * than offering a button that would fail.
 */
export const VapidPublicKeyResponseSchema = z
  .object({
    /** URL-safe base64 VAPID public key, or `null` when push is unavailable. */
    key: z.string().nullable(),
  })
  .openapi('VapidPublicKeyResponse');

/** Response body of `GET /api/push/vapid-public-key`. */
export type VapidPublicKeyResponse = z.infer<typeof VapidPublicKeyResponseSchema>;

/**
 * Exactly what a push carries to a browser — the service worker's whole input.
 *
 * **This is a security boundary, not a convenience type.** A push payload is
 * decrypted by a browser DorkOS is not open in and drawn by the operating
 * system, often on a locked screen. So it carries a title, a short body, a route
 * to open, and the id needed to de-duplicate — never a tool input, never
 * transcript content, never anything a model wrote (spec, Security
 * Considerations).
 */
export const WebPushPayloadSchema = z
  .object({
    /** The one line the banner shows. */
    title: z.string().min(1),
    /** An optional second line. */
    body: z.string().optional(),
    /** Client route to open on click, e.g. `/session?session=abc`. */
    deepLink: z.string().min(1),
    /**
     * What this push is about — the notification id when there is a row, or the
     * standing subject's key when there is not. Used as the OS notification
     * `tag`, so a re-push about the same thing replaces rather than stacks.
     */
    notificationId: z.string().min(1),
    /** How loud. Only `blocking` escalates today, and only it makes a sound. */
    tier: NotificationTierSchema,
  })
  .openapi('WebPushPayload');

/** Exactly what a push carries to a browser. */
export type WebPushPayload = z.infer<typeof WebPushPayloadSchema>;

/** Stable sign-in subject; legacy runtime-only subjects remain readable. */
export function signinSubjectId(runtime: string, accountRoot?: string): string {
  return accountRoot ? `${runtime}:${accountRoot}` : runtime;
}

/** Read an account target from a sign-in subject without guessing a default. */
export function signinTarget(subjectId: string): { runtime: string; accountRoot?: string } {
  const separator = subjectId.indexOf(':');
  return separator < 0
    ? { runtime: subjectId }
    : { runtime: subjectId.slice(0, separator), accountRoot: subjectId.slice(separator + 1) };
}
