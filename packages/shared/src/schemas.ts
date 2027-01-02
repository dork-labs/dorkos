import { ErrorCategorySchema, ErrorEventSchema } from './error-event-schemas.js';
export {
  ErrorCategorySchema,
  ErrorEventSchema,
  type ErrorCategory,
  type ErrorEvent,
} from './error-event-schemas.js';
import { ApprovalAnswerContextSchema } from './step-up.js';
import {
  TimingFields,
  ModelRequestEventSchema,
  TextDeltaSchema,
  ThinkingDeltaSchema,
  ToolProgressEventSchema,
} from './timing-events.js';
export {
  ModelRequestEventSchema,
  TextDeltaSchema,
  ThinkingDeltaSchema,
  ToolProgressEventSchema,
  type ModelRequestEvent,
  type TextDelta,
  type ThinkingDelta,
  type ToolProgressEvent,
} from './timing-events.js';
import {
  ScheduleOriginMarksSchema,
  TaskApprovalReceiptSchema,
  TaskReviewPresentationSchema,
} from './task-approval-schemas.js';
export {
  ScheduleOriginMarksSchema,
  TaskApproverSchema,
  TaskApprovalViaSchema,
  TaskRunPlaceSchema,
} from './task-approval-schemas.js';
export type {
  ScheduleOriginMarks,
  TaskApprover,
  TaskApprovalVia,
  TaskRunPlace,
} from './task-approval-schemas.js';
import { CanvasChannelDeclarationSchema } from './canvas-channel-schemas.js';
import {
  SendMessageReceiptSchema,
  SessionDorkosToolsSchema,
  SessionLaunchWarningShape,
} from './session-launch-schemas.js';
export {
  LAUNCH_WARNING_WORDS,
  SessionDorkosToolsSchema,
  SessionLaunchWarningSchema,
  type SessionDorkosTools,
  type SessionLaunchWarning,
} from './session-launch-schemas.js';
/**
 * Zod schemas — single source of truth for all shared types and OpenAPI metadata.
 *
 * Each schema exports an inferred TypeScript type. Types are re-exported from `types.ts`
 * for backward-compatible imports. Schemas are consumed by the OpenAPI registry for
 * auto-generated API documentation and by route handlers for request validation.
 *
 * @module shared/schemas
 */
import { z } from 'zod';
import { extendZodWithOpenApiOnce } from './zod-openapi.js';
import { TaskCronSchema } from './task-cron.js';
import {
  nextCursorOutput,
  pageCursorInput,
  pageLimitInput,
  PageQuerySchema,
  retiredPageParam,
} from './paging.js';
// `ClientContextSchema` lives in additional-context.ts. `UiStateSchema` has its own
// module so additional-context.ts never imports this file back: a cycle here let
// Vitest's module runner hand a half-built copy of this file to a second import.
import { ClientContextSchema } from './additional-context.js';
import { UiStateSchema } from './ui-state-schema.js';
import { PendingApprovalSchema, CapabilityApprovalOutcomeSchema } from './approval-schemas.js';
import {
  SidebarPrefsSchema,
  ShapeUserPrefsSchema,
  StatusBarPrefsSchema,
  ComposerPrefsSchema,
  NotificationPrefsSchema,
  RemoteAccessModeSchema,
} from './config-schema.js';
import { SavedPlacementSchema } from './mini-app-placement.js';
import { PERMISSION_PRESETS } from './permissions/permission-ids.js';
// The effort ladder itself lives in the dependency-free constants module so this
// file and `config-schema.ts` (which this file already imports) can both build
// their enums from ONE list — see `EFFORT_LEVELS` for why it cannot live in either.
import { EFFORT_LEVELS } from './constants.js';
// Type-only import: `ui-widget.ts` value-imports `UiCommandSchema` from this
// module, so a value import of `WidgetDocumentSchema` here would form a
// load-time cycle. The canvas `widget` content carries the document typed but
// validated on the client (see the `widget` variant note below).
import type { WidgetDocument } from './ui-widget.js';
// Type-only: the stop vocabulary's home is the runtime contract, and this module
// only restates it for the wire (see `PermissionStopSchema`).
import type { PermissionStop } from './agent-runtime.js';
// A leaf module (zod only), so this value import forms no load-time cycle.
import { AccountUsageSchema } from './account-usage.js';
import { ProjectRefSchema } from './project-schemas.js';
import { isSpecificPermissionRule } from './permission-rules.js';
import {
  CONNECTOR_READ_ID,
  isConnectorReadRequest,
  MAX_CONNECTOR_READ_REQUESTS,
} from './connector-read-requests.js';
// A leaf module (zod only), so this value import forms no load-time cycle.
import {
  ChatMessageStampSchema,
  QueuedChatEntrySchema,
  PromptSourceSchema,
  RoomMessageStampSchema,
} from './chat-messages.js';

extendZodWithOpenApiOnce();

// === Enums ===

/**
 * The permission-mode ids DorkOS's own long-lived surfaces name directly —
 * scheduled tasks, relay bindings, config defaults.
 *
 * NOT the set of ids that exist. A runtime names its own modes and declares
 * what each one does, so this enum is the union of the names DorkOS's runtimes
 * happen to use, not a definition. Do NOT reach for it to validate a mode id
 * arriving from a client: use {@link PermissionModeIdSchema} and let the
 * session's own runtime say whether it declares the id (`test-mode` names all
 * three of its modes outside this enum on purpose).
 */
export const PermissionModeSchema = z
  .enum(['default', 'plan', 'acceptEdits', 'dontAsk', 'bypassPermissions', 'auto'])
  .openapi('PermissionMode');

/** A permission-mode id DorkOS names directly. See {@link PermissionModeSchema}. */
export type PermissionMode = z.infer<typeof PermissionModeSchema>;

/**
 * A permission-mode id as a REQUEST carries it — any well-formed id, not a
 * member of {@link PermissionModeSchema}.
 *
 * ## Why this is a string and not the enum
 *
 * A runtime names its own permission modes: `PermissionModeDescriptor.id` is a
 * `string`, and what a mode MEANS is read off the descriptor's semantics
 * (`stop`/`asks`/`reach`), never off its name. `PermissionModeSchema` is the
 * union of the ids DorkOS's own runtimes happened to pick, so validating a
 * request against it is a hardcoded id list wearing a schema — and it was
 * wrong in practice: `test-mode` deliberately names its three modes outside
 * that union, so its mode picker could never be applied. The request was
 * refused at the schema boundary before anything that knows about runtimes got
 * to look at it.
 *
 * ## What still validates the id
 *
 * This shape check is a bound, not the authority. The authority is the owning
 * runtime's own capability declaration, enforced server-side in
 * `PATCH /api/sessions/:id`: an id that runtime does not declare is refused
 * with `UNSUPPORTED_PERMISSION_MODE`, whether or not the shared enum contains
 * it. The refusal moved from a list of names to the runtime that owns the
 * session, which is the only thing that can answer the question correctly.
 *
 * The pattern and length bound keep an id that no runtime could ever declare
 * out of a persisted settings row or a log line.
 *
 * ## This shape is a CONTRACT on declared ids, not just a filter on requests
 *
 * A bound only stays honest if every id a runtime can declare fits through it —
 * otherwise a runtime naming a mode `_internal` or `read only` gets the DOR-811
 * defect back, refused for its shape before its own runtime is consulted, with
 * the enum swapped for a regex. So every mode every shipped runtime declares is
 * checked against this schema by
 * `apps/server/src/services/runtimes/__tests__/permission-semantics.test.ts`,
 * alongside the rest of the descriptor contract. A profile that names a mode
 * outside this shape fails that suite; widen the pattern here rather than
 * working around it there.
 *
 * ## Also the shape of the OUTGOING id (DOR-851)
 *
 * `Session.permissionMode` and `SessionStatus.permissionMode` carry the SAME
 * kind of value on the way out that this schema validates on the way in: the
 * id the session's own runtime actually reports, which for `test-mode` is one
 * of its three deliberately-non-enum ids. Before DOR-851 those two fields still
 * validated against {@link PermissionModeSchema} — harmless while every runtime
 * happened to report an enum id, but the moment `test-mode`'s birth mode
 * started reporting its OWN declared default (DOR-811's fix, `always-allow`)
 * every `session_upserted`/`session_status` broadcast for that runtime failed
 * `SessionListEventSchema` and was silently dropped by
 * `SessionListBroadcaster`, emptying the session list for that runtime's
 * sessions entirely. The two directions are the same contract — a runtime
 * names its own modes — so they share this one schema.
 *
 * ## And the shape of the STORED id (DOR-885)
 *
 * {@link SessionSettingsSchema} is the third face of the same value: what a
 * PATCH asks for, what `session_metadata.permission_mode` holds, and what a
 * runtime is handed back on the next turn. It kept the narrow enum until
 * DOR-885 — a type lie about a text column that already held `always-allow` —
 * and every `as PermissionMode` between the store and a display surface existed
 * to paper over it. In, out and at rest are one contract.
 */
export const PermissionModeIdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/, 'Not a valid permission mode id')
  .openapi('PermissionModeId');

/** A permission-mode id as a request carries it. See {@link PermissionModeIdSchema}. */
export type PermissionModeId = z.infer<typeof PermissionModeIdSchema>;

/**
 * A Trust Dial position on the wire — the runtime-neutral half of a permission
 * mode (spec `trust-dial`, decision 2).
 *
 * The vocabulary's home is {@link PermissionStop} in `agent-runtime.ts`, which
 * every runtime declares against; this is the same three words in the shape the
 * API and OpenAPI export need. The two are pinned together by
 * {@link AssertStopVocabulary} below, so adding a fourth stop in one place fails
 * the build rather than shipping two disagreeing lists.
 */
export const PermissionStopSchema = z.enum(['ask', 'act', 'autonomy']).openapi('PermissionStop');

/** A Trust Dial position. See {@link PermissionStopSchema}. */
export type PermissionStopValue = z.infer<typeof PermissionStopSchema>;

/**
 * Compile-time proof that the wire enum and {@link PermissionStop} name the same
 * three stops, in both directions. Never evaluated; `never` on either side is a
 * type error at the declaration.
 *
 * @internal
 */
type AssertStopVocabulary = [PermissionStopValue] extends [PermissionStop]
  ? [PermissionStop] extends [PermissionStopValue]
    ? true
    : never
  : never;
const _assertStopVocabulary: AssertStopVocabulary = true;
void _assertStopVocabulary;

export const SessionTaskStatusSchema = z
  .enum(['pending', 'in_progress', 'completed'])
  .openapi('SessionTaskStatus');

export type SessionTaskStatus = z.infer<typeof SessionTaskStatusSchema>;

export const StreamEventTypeSchema = z
  .enum([
    'text_delta',
    'tool_call_start',
    'model_request',
    'tool_call_delta',
    'tool_call_end',
    'tool_result',
    'tool_progress',
    'approval_required',
    'question_prompt',
    'error',
    'api_retry',
    'done',
    'session_status',
    'task_update',
    'relay_receipt',
    'message_delivered',
    'relay_message',
    'thinking_delta',
    'background_task_started',
    'background_task_progress',
    'background_task_done',
    'subagent_text_delta',
    'system_status',
    'operation_progress',
    'memory_recall',
    'compact_boundary',
    'prompt_suggestion',
    'hook_started',
    'hook_progress',
    'hook_response',
    'ui_command',
    'devtools_capture_request',
    'devtools_action_request',
    'devtools_recording_request',
    'session_state_changed',
    'context_usage',
    'elicitation_prompt',
    'elicitation_complete',
    'permission_denied',
    'model_substituted',
    'project_addons_off',
    'opencode_helpers_off',
    'work_left_running',
    'work_left_ended',
    'interaction_cancelled',
    'capability_approval_required',
    'capability_approval_resolved',
    'mcp_signin_required',
    'mcp_signin_resolved',
    // An image the turn produced — a model that draws pictures, a tool that
    // hands back a screenshot. Carries a REFERENCE to stored bytes, never the
    // bytes themselves; {@link SessionImageEventSchema} says why that
    // distinction is load-bearing on a stream that gets replayed.
    'image_attachment',
  ])
  .openapi('StreamEventType');

export type StreamEventType = z.infer<typeof StreamEventTypeSchema>;

// === Question / Option Types ===

export const QuestionOptionSchema = z
  .object({
    label: z.string(),
    description: z.string().optional(),
  })
  .openapi('QuestionOption');

export type QuestionOption = z.infer<typeof QuestionOptionSchema>;

/**
 * One question from an `AskUserQuestion` call.
 *
 * `header` and `multiSelect` default rather than being required, because a
 * transcript holds the model's raw tool input and the model does not always
 * send both. A required field here failed the whole session snapshot on one
 * such question, and the session never loaded (DOR-2075). An empty `header`
 * means "no chip"; a missing `multiSelect` means single-choice.
 */
export const QuestionItemSchema = z
  .object({
    header: z.string().default(''),
    question: z.string(),
    options: z.array(QuestionOptionSchema),
    multiSelect: z.boolean().default(false),
  })
  .openapi('QuestionItem');

export type QuestionItem = z.infer<typeof QuestionItemSchema>;

// === Session Types ===

export const EffortLevelSchema = z.enum(EFFORT_LEVELS).openapi('EffortLevel');
export type EffortLevel = z.infer<typeof EffortLevelSchema>;

/**
 * What started a session.
 *
 * `channel` is a BRIDGED chat (Telegram, Slack, a webhook) and `room` is one of
 * this machine's own rooms — a channel or a DM in the cockpit. They are two
 * different facts and the names are unfortunately close, which is why `room`
 * exists rather than being folded into `channel`: a room's turns are engine runs
 * under a thread the reader can already see (ADR 260808-140954,
 * thread-over-sessions), so a surface that lists threads has to be able to tell
 * them apart and drop the run.
 *
 * `room` is only ever assigned by the server-side overlay that joins against
 * `room_sessions` — the transcript-head classifier cannot see it, because a room
 * turn carries no marker of its own.
 */
export const SessionOriginSchema = z
  .enum(['user', 'agent', 'channel', 'room', 'task', 'external'])
  .openapi('SessionOrigin');
export type SessionOrigin = z.infer<typeof SessionOriginSchema>;

/**
 * Coarse lifecycle phase of a session. `streaming` while a turn produces
 * output, `blocked` while an interaction awaits the operator, `interrupted`
 * when a turn was aborted, `error` on a terminal failure, `idle` otherwise.
 *
 * Defined here rather than in `session-stream.ts` (which re-exports it) because
 * {@link SessionSchema} carries it, and `session-stream.ts` imports this module:
 * the other direction would be a load-time cycle.
 */
export const SessionLifecycleSchema = z
  .enum(['idle', 'streaming', 'blocked', 'error', 'interrupted'])
  .openapi('SessionLifecycle');

/** Inferred type for {@link SessionLifecycleSchema}. */
export type SessionLifecycle = z.infer<typeof SessionLifecycleSchema>;

/**
 * What happens next for a session whose account ran out of usage (spec
 * `claude-account-fleet` D9):
 *
 * - `ask`: nothing until the operator picks (the default). `carryOver: false`
 *   says the session did not start here (a room, a schedule, a binding), so it
 *   can only wait for the reset. `kept: true` says a person cancelled a move
 *   for this limit, so nothing moves the session by itself again.
 * - `auto`: the work carries over to account `target` at `fireAt` (ISO-8601).
 * - `waiting`: the operator (or the advisor) chose to wait for the reset.
 *   `resumeAt` is when to look again; `autoResume` whether the session then
 *   continues by itself; `resetConfirmedAt` when a reading proved the reset;
 *   `unconfirmed` when none could; `carryOver: false` is kept from the `ask`
 *   plan it replaced.
 * - `continued`: the work carried over to session `sessionId` on account `accountId`.
 */
export const LimitPlanSchema = z
  .discriminatedUnion('mode', [
    z.object({
      mode: z.literal('ask'),
      carryOver: z.literal(false).optional(),
      kept: z.literal(true).optional(),
    }),
    z.object({
      mode: z.literal('auto'),
      target: z.string(),
      fireAt: z.string().datetime({ offset: true }),
    }),
    z.object({
      mode: z.literal('waiting'),
      resumeAt: z.string().nullable().default(null),
      autoResume: z.boolean().default(false),
      resetConfirmedAt: z.string().optional(),
      unconfirmed: z.literal(true).optional(),
      carryOver: z.literal(false).optional(),
    }),
    z.object({ mode: z.literal('continued'), sessionId: z.string(), accountId: z.string() }),
  ])
  .openapi('LimitPlan');

/** Inferred type for {@link LimitPlanSchema}. */
export type LimitPlan = z.infer<typeof LimitPlanSchema>;

/**
 * Where a limited session stands, set by the server whenever its limit or plan
 * changes (spec `claude-account-fleet` D9, "The states core emits"):
 *
 * - `limited`: plan `ask`; another account exists and at least one could take the work.
 * - `wait-only`: plan `ask`, and the session can only wait (it did not start
 *   here, or there is no other account).
 * - `model-limited`: only one model's window ran out, the account still has
 *   room, and another model is offered ({@link SessionLimitSchema} `modelFallback`).
 * - `all-accounts-out`: plan `ask`; other accounts exist and none has room
 *   (`allOut` names the earliest reset).
 * - `handing-off`: plan `auto`, counting down to `fireAt`.
 * - `moved`: plan `continued`; the work is in another session.
 * - `waiting-reset`: plan `waiting`, the reset not confirmed yet.
 * - `reset-ready`: plan `waiting`, and the reset is confirmed (or could not be)
 *   with no automatic resume.
 */
export const LimitStateSchema = z
  .enum([
    'limited',
    'wait-only',
    'model-limited',
    'all-accounts-out',
    'handing-off',
    'moved',
    'waiting-reset',
    'reset-ready',
  ])
  .openapi('LimitState');

/** Inferred type for {@link LimitStateSchema}. */
export type LimitState = z.infer<typeof LimitStateSchema>;

/**
 * A hard usage limit the session's account reported during its last turn
 * (spec `claude-account-fleet` D4). A session in this state is shown as
 * "limited" (see `sessionDisplayState` in `session-stream.ts`); its lifecycle
 * is untouched.
 *
 * Defined here rather than in `session-stream.ts` (which re-exports it) for the
 * same reason as {@link SessionLifecycleSchema}.
 */
export const SessionLimitSchema = z
  .object({
    /** The registry id of the account that ran out, or `null` when it is not registered. */
    accountId: z.string().nullable(),
    /** The ledger window key that rejected work, such as `five_hour`. */
    window: z.string(),
    /** When that window resets, ISO-8601, or `null` when unknown. */
    resetsAt: z.string().nullable(),
    /** When the limit was hit, ISO-8601. */
    since: z.string(),
    /** What happens next ({@link LimitPlanSchema}); `ask` when absent. */
    plan: LimitPlanSchema.default({ mode: 'ask' }),
    /**
     * `model` when only one model's window ran out (`seven_day_opus`,
     * `seven_day_sonnet`, a `model:*` bucket), else `account`.
     */
    scope: z.enum(['account', 'model']).default('account'),
    /** Where the limit stands ({@link LimitStateSchema}); `limited` in an older snapshot. */
    state: LimitStateSchema.default('limited'),
    /** The model the same account can keep going on, when only one model ran out. */
    modelFallback: z.string().optional(),
    /** With `all-accounts-out`: the account that comes back first, and when. */
    allOut: z.object({ accountId: z.string(), resetsAt: z.string().nullable() }).optional(),
  })
  .openapi('SessionLimit');

/** Inferred type for {@link SessionLimitSchema}. */
export type SessionLimit = z.infer<typeof SessionLimitSchema>;

/**
 * One account a limited session may continue on, as `GET
 * /api/sessions/:id/continue-options` serves it (spec D9 "Ranking").
 */
export const ContinueAccountOptionSchema = z
  .object({
    /** The runtime the account belongs to. */
    runtime: z.string(),
    /** The registry id. */
    id: z.string(),
    /** What the operator calls the account, or `null` when unnamed. */
    label: z.string().nullable(),
    /** The resolved display color. */
    color: z.string(),
    /** The account's current usage. */
    usage: AccountUsageSchema,
    /** Whether work may go to it now. A person may still pick one that is not. */
    eligible: z.boolean(),
    /** Why, in plain words. */
    reason: z.string(),
    /** The advisor's badge, when it gave one. */
    badge: z.enum(['recommended', 'reserved']).optional(),
    /**
     * `true` when the account may not work in this session's project (spec
     * `flow-multiproject` §8.4): shown so a person sees why, never pickable,
     * and `reason` says which rule ("Only for client-app"). Absent otherwise.
     */
    notAllowed: z.literal(true).optional(),
  })
  .openapi('ContinueAccountOption');

/** Inferred type for {@link ContinueAccountOptionSchema}. */
export type ContinueAccountOption = z.infer<typeof ContinueAccountOptionSchema>;

/** The answer to `GET /api/sessions/:id/continue-options`. */
export const ContinueOptionsResponseSchema = z
  .object({
    /** The session's current plan. */
    plan: LimitPlanSchema,
    /** The accounts to offer, in order; the account that ran out is not among them. */
    ranking: z.object({
      accounts: z.array(ContinueAccountOptionSchema),
      /** The account to suggest first, or `null` when none has room. */
      recommendedId: z.string().nullable(),
    }),
    /** True when the account advisor's ranking was used, false for DorkOS's own. */
    advised: z.boolean(),
    /**
     * Whether DorkOS credits are offered as one more place to continue (ADR
     * 261001-000811): `true` only while they can be had and the session is one
     * a person may move. Offered, never recommended, and never picked by an
     * automatic handoff. Absent on a server too old to offer them.
     */
    credits: z.boolean().optional(),
  })
  .openapi('ContinueOptionsResponse');

/** Inferred type for {@link ContinueOptionsResponseSchema}. */
export type ContinueOptionsResponse = z.infer<typeof ContinueOptionsResponseSchema>;

/**
 * The body of `POST /api/sessions/:id/continue`: `account` carries the work
 * over to a new session on that account (with `model` as the new session's
 * model), on `runtime` when the account advisor offered that runtime's account
 * (default: the session's own); `model` alone switches the same session's
 * model and continues it.
 */
export const ContinueSessionRequestSchema = z
  .object({
    account: z.string().min(1).optional(),
    runtime: z.string().min(1).optional(),
    model: z.string().min(1).optional(),
  })
  .openapi('ContinueSessionRequest');

/** Inferred type for {@link ContinueSessionRequestSchema}. */
export type ContinueSessionRequest = z.infer<typeof ContinueSessionRequestSchema>;

/**
 * The answer to `POST /api/sessions/:id/continue`: the session the work
 * continues in (a new one for a carry-over, the same one for a model switch).
 * ABSENT when the Flow extension accepted the move and will report the new
 * session itself; the session's plan shows the handoff meanwhile.
 */
export const ContinueSessionResponseSchema = z
  .object({ sessionId: z.string().optional() })
  .openapi('ContinueSessionResponse');

/** Inferred type for {@link ContinueSessionResponseSchema}. */
export type ContinueSessionResponse = z.infer<typeof ContinueSessionResponseSchema>;

/** The body of `POST /api/sessions/:id/wait`. */
export const WaitForResetRequestSchema = z
  .object({
    /** Whether the session continues by itself once the reset is confirmed. */
    autoResume: z.boolean().optional(),
  })
  .openapi('WaitForResetRequest');

/** Inferred type for {@link WaitForResetRequestSchema}. */
export type WaitForResetRequest = z.infer<typeof WaitForResetRequestSchema>;

/** The answer to `POST /api/sessions/:id/wait` and `DELETE /api/sessions/:id/continue`. */
export const LimitPlanResponseSchema = z
  .object({ plan: LimitPlanSchema })
  .openapi('LimitPlanResponse');

/** Inferred type for {@link LimitPlanResponseSchema}. */
export type LimitPlanResponse = z.infer<typeof LimitPlanResponseSchema>;

/**
 * One tracker item a chat is working on (spec `flow-multiproject` §6.8, N9).
 *
 * `via` says how: `this-chat` when flow runs the item in this chat, `own-chat`
 * when this chat started the work and it runs in a chat of its own. That chat
 * is `ownChatSessionId` when it is a DorkOS chat, else null (and it is always
 * null for `this-chat`).
 */
export const TrackerItemRefSchema = z
  .object({
    /** The tracker identifier, e.g. `DOR-2387`. */
    id: z.string(),
    /** The flow stage the run is in, or null when it reports none. */
    stage: z.string().nullable(),
    /** The run's own status, or null when it reports none. */
    runStatus: z.string().nullable(),
    /** ISO-8601 time the run started. */
    startedAt: z.string(),
    /** `this-chat`: this chat works on it. `own-chat`: this chat started it and it runs in its own chat. */
    via: z.enum(['this-chat', 'own-chat']),
    /** The chat the work runs in: the "Open its chat" target. Null for `this-chat`, or when it is not a DorkOS chat. */
    ownChatSessionId: z.string().nullable(),
  })
  .openapi('TrackerItemRef');

/** One tracker item a chat is working on. See {@link TrackerItemRefSchema}. */
export type TrackerItemRef = z.infer<typeof TrackerItemRefSchema>;

/**
 * Who started a chat that no person typed into (spec `flow-multiproject`
 * §7.7, §11.4): an extension (`api.startWork`, `ctx.sessions.start`) or another
 * chat (the `session_start` tool). The chat draws it as its first line, never
 * sent to the model: "Started by the Flow extension: <reason>", or "Started from <that chat's
 * title>: <reason>" with a link to that chat.
 */
export const SessionStartedBySchema = z
  .discriminatedUnion('kind', [
    z.object({
      kind: z.literal('extension'),
      /** The extension's id. */
      extensionId: z.string(),
      /** Its manifest name, as the first line says it. */
      extensionName: z.string(),
      /** Why it was started (1-200). */
      reason: z.string(),
    }),
    z.object({
      kind: z.literal('chat'),
      /** The chat that started it: the first line's link. */
      sessionId: z.string(),
      /** That chat's title, or null when this server cannot name it. */
      title: z.string().nullable(),
      /** Why it was started, or null when the chat gave no reason. */
      reason: z.string().nullable(),
      /**
       * The permission level it was started at (spec
       * `inherited-start-permission`): the mode it ran at, on this chat's own
       * runtime, and whether it matched the starting chat's level at that
       * moment. It follows its agent's level, so it can differ either way.
       * Null for a chat started before the level was recorded. The record of
       * the start — the chat's mode now is its own `permissionMode`.
       */
      permission: z
        .object({
          /** The mode id it started at. */
          mode: z.string(),
          /** Whether it was the starting chat's own level. */
          sameAsStarter: z.boolean(),
        })
        .nullable(),
    }),
  ])
  .openapi('SessionStartedBy');

/**
 * The computer a chat stays on after its agent moved to another one (spec
 * `space-computer-contract` §9): the chat takes no new turn. The home fills it
 * from its own records; nothing the other computer says is in it.
 */
export const SessionStaysOnSchema = z
  .object({
    /**
     * The name this home gave that computer. ABSENT when the chat stays on the
     * home itself, or the home no longer knows the computer.
     */
    computerName: z.string().optional(),
  })
  .openapi('SessionStaysOn');

/** The computer a chat stays on. See {@link SessionStaysOnSchema}. */
export type SessionStaysOn = z.infer<typeof SessionStaysOnSchema>;

/** Who started a chat. See {@link SessionStartedBySchema}. */
export type SessionStartedBy = z.infer<typeof SessionStartedBySchema>;

export const SessionSchema = z
  .object({
    ...SessionLaunchWarningShape,
    dorkosTools: SessionDorkosToolsSchema.optional(),
    id: z.string().uuid(),
    title: z.string(),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
    lastMessagePreview: z.string().optional(),
    /**
     * The id the session's OWN runtime reports, not necessarily a member of
     * {@link PermissionModeSchema} (DOR-851) — `test-mode` reports its three
     * deliberately-non-enum ids, and this field carries whatever a runtime's
     * own descriptor names. See {@link PermissionModeIdSchema}.
     */
    permissionMode: PermissionModeIdSchema,
    runtime: z.string(),
    model: z.string().optional(),
    effort: EffortLevelSchema.optional(),
    fastMode: z.boolean().optional(),
    /**
     * Best-effort context-window token count for the session — the tokens
     * currently occupying the window (input + cache-read + cache-creation, per
     * `sumContextTokens`). Populated on the list wire by claude-code from its
     * JSONL tail (fresh as the last turn, mtime-cached) and on a single-session
     * read. ABSENT when no reading is available — codex/opencode closed-session
     * list rows, or an unreadable tail — in which case the client shows an
     * honest "unknown" gauge, never a fabricated 0%. Percent is derived
     * client-side against the model's context window (`ModelOption.contextWindow`).
     */
    contextTokens: z.number().int().optional(),
    /**
     * ISO-8601 timestamp of the most recent AUTO-triggered context compaction
     * visible in the session's readable transcript tail (claude-code only;
     * codex and opencode report compaction live only). ABSENT means no
     * auto-compaction is visible in the tail — either the session never
     * auto-compacted, or the boundary has scrolled past the 64 KB tail window
     * as the session grew (an honest, disclosed limitation; durable recency is
     * a deferred follow-up). Drives the row's discreet "auto-compacted" marker.
     */
    lastAutoCompactAt: z.string().datetime().optional(),
    /**
     * Best-effort classification of what initiated this session, derived from
     * durable markers in the transcript head (never persisted, never trusted as
     * a security boundary). ABSENT means user-initiated — the unmarked default —
     * so runtimes that never receive automated traffic need no changes.
     */
    origin: SessionOriginSchema.optional(),
    /**
     * Short human-readable origin descriptor for non-user origins, e.g.
     * "Telegram", "warden (agent)", "Scheduled task · daily-digest", "A2A client".
     * Absent when `origin` is absent or no better label than the kind exists.
     */
    originLabel: z.string().optional(),
    /**
     * The id of the room that started this session, when one did — the exact
     * room, not a name that might belong to two of them.
     *
     * Present only alongside `origin: 'room'`, and stamped from the server's own
     * `room_sessions` binding (`applyRoomOriginOverlay`). ABSENT everywhere else,
     * including on a room turn that a scheduled run then claims: Pulse wins the
     * origin, so it takes this with it rather than leaving an id under a `task`.
     *
     * **Why it exists beside {@link Session.originLabel}, which names the same
     * room.** A label is a name and names are not unique here. Channel slugs are
     * unique only among LIVE channels (`rooms_channel_slug_unique` is partial on
     * `archived = 0`), so an archived `#shipping` and a live `#shipping` are both
     * legal at once — and nothing stops a direct message being titled `#general`.
     * A client joining conversations to rooms by label had to pick one of the
     * colliding rooms and was silently wrong for the other: turns from the
     * archived room were offered under the live one, and the losing room showed
     * no conversations at all (DOR-1157). An id cannot collide.
     *
     * The label stays: it is what a person READS, it tracks renames (the binding
     * is joined to the live `rooms` row on every request), and it is the honest
     * fallback for a room this reader cannot see.
     */
    originRoomId: z.string().optional(),
    /** Best-effort account location, such as the Claude Code transcript's config directory. */
    account: z.string().optional(),
    /** Registered account or named profile ID, when known. */
    accountId: z.string().optional(),
    /**
     * The session's live status in this server process: its lifecycle and any
     * usage limit it hit. ABSENT when the session is not live in this process
     * and has no stored limit; read it as idle.
     */
    status: z
      .object({
        lifecycle: SessionLifecycleSchema,
        limit: SessionLimitSchema.nullable(),
        /**
         * Account-wide cached usage for the account this session bills, as
         * `SessionStatus.accountUsage` carries it (spec `claude-account-fleet`
         * §6 U). Set by `GET /api/sessions/:id`; ABSENT on the list, whose
         * envelope carries each account once.
         */
        accountUsage: AccountUsageSchema.nullable().optional(),
      })
      .optional(),
    /**
     * Every tracker item this chat is working on, newest first (spec
     * `flow-multiproject` §6.8): runs flow records for this chat
     * (`via: 'this-chat'`), and runs this chat started that work in chats of
     * their own (`via: 'own-chat'`). ABSENT when no run names this session.
     */
    trackerItems: z.array(TrackerItemRefSchema).optional(),
    /**
     * Who started this chat, when an extension or another chat did (spec
     * `flow-multiproject` §7.7). Stamped from the server's own
     * `session_started_by` row by the session-origin overlays, on the session
     * routes and the live session list alike. ABSENT for a chat a person
     * started.
     */
    startedBy: SessionStartedBySchema.optional(),
    /**
     * Set by `GET /api/sessions/:id` when the chat's agent has moved to another
     * computer, so the chat takes no new turn (spec `space-computer-contract`
     * §9). ABSENT otherwise, and always absent on the list.
     */
    staysOn: SessionStaysOnSchema.optional(),
    /**
     * ISO-8601 timestamp of the last message a PERSON sent in this session —
     * the server half of the sidebar's interaction-recency order key
     * (`lastInteractionAt = max(userLastMessageAt, userLastOpenedAt)`, spec
     * `sidebar-now-today-library` BC-16). The name matches BC-16 and the
     * client's own key rather than the `last…At` shape of its neighbours here,
     * because one name across the wire and the consumer is worth more than
     * local symmetry.
     *
     * Deliberately NOT {@link Session.updatedAt}: `updatedAt` moves every time
     * the AGENT writes (for claude-code it is the transcript's mtime), which is
     * exactly the signal Today must not reorder on. This field moves only when
     * a person writes, so a row whose agent has been working for an hour keeps
     * its place.
     *
     * ABSENT means nobody can honestly say — omission, never a guess, and the
     * client then orders that row by its local `userLastOpenedAt` alone. It is
     * absent in four situations, and the last two are the interesting ones:
     *
     * 1. **The runtime cannot derive it.** Codex, opencode and test-mode all
     *    omit it; each says why in its conformance declaration.
     * 2. **The person's last turn is out of reach.** Claude-code reads it from
     *    the transcript tail it already reads (64 KB), which covered ~90% of
     *    conversations touched in the last week when measured over 474 real
     *    transcripts. A longer agent monologue pushes the turn out of the
     *    window and the row honestly says nothing.
     * 3. **Nobody wrote the message.** The `user` role is a wire role, not an
     *    author: tool results, resume bootstraps, compaction summaries, DorkOS's
     *    own corrective notes and relay hand-offs from other agents all arrive
     *    on it, and none of them count.
     * 4. **Nobody wrote in the SESSION.** A scheduled task's prompt and a room
     *    post by another agent arrive as plain, unmarked user text that no
     *    content rule can tell from something you typed — so a session whose
     *    `origin` is `agent`, `task` or `room` reports nothing at all. A
     *    `channel` session still reports: that IS a person, writing from
     *    Telegram or Slack.
     *
     * Best-effort and never a security boundary — the markers it reads are the
     * same advisory ones {@link Session.origin} is derived from.
     *
     * One exception to 4 (spec `your-activity-first` D5): a message you wrote
     * from the app into such a chat is recorded on the server when it is sent,
     * so the field comes back as that time. The transcript's value for those
     * origins is still dropped first; only your own recorded write returns.
     */
    userLastMessageAt: z.string().datetime().optional(),
    /**
     * ISO-8601 timestamp of the last time YOU touched this chat — opened it on
     * the chat page or wrote in it from the app, whichever is later (spec
     * `your-activity-first` D1, D5). Held on the server, so every device and
     * browser agrees on it, and recorded only for a person at the app: an
     * agent, a room turn, a task or a script never moves it.
     *
     * It is what Today, the agent click and the chat lists order your chats by,
     * and what makes a chat yours whatever started it. Absent when you have not
     * touched the chat since this was recorded — there is no backfill from old
     * transcripts.
     */
    lastTouchedByYouAt: z.string().datetime().optional(),
    cwd: z.string().optional(),
  })
  .openapi('Session');

export type Session = z.infer<typeof SessionSchema>;

/**
 * What `PATCH /api/sessions/:id` answers with: the session as it now stands,
 * plus the things the session itself cannot say.
 *
 * The extra fields are deliberately NOT part of {@link SessionSchema}. Each is a
 * fact about one write at one moment, not a property of the session, and a
 * session carrying them around would go stale the instant the next turn started.
 */
export const SessionUpdateResponseSchema = SessionSchema.extend({
  /**
   * The stricter permission mode is saved, but the reply already in flight
   * keeps the looser one it started under — the new mode applies from the next
   * reply. Present only on a `202`, and only for a tightening.
   */
  permissionModePendingUntilNextTurn: z.literal(true).optional(),
  /**
   * The `runtime` above is an INFERENCE, not this session's owner: nothing has
   * recorded one. So the server answered with the legacy default reads fall
   * back to, which can contradict the `runtime` hint the caller just sent
   * (DOR-1693).
   *
   * "No recorded owner" is NOT "brand new". A binding is written by an
   * interactive session's first turn (ADR-0255) and by nothing else, so a
   * scheduled run or a room turn can go many turns and still have no row. Read
   * this as "unowned", never as "unused".
   *
   * Present only when the runtime is a guess; absent means the `runtime` field
   * names the session's recorded owner. Never `false`: a client that does not
   * know this field reads the same body it always did.
   */
  runtimeUnbound: z.literal(true).optional(),
}).openapi('SessionUpdateResponse');

/** Inferred type for {@link SessionUpdateResponseSchema}. */
export type SessionUpdateResponse = z.infer<typeof SessionUpdateResponseSchema>;

/**
 * The mutable per-session settings an operator can change. Defined once and
 * reused for the update request, the runtime `MessageOpts`/`SessionOpts`, and
 * the persisted `session_metadata` columns (ADR-0260). An omitted field means
 * "no change" / "no explicit preference" (the runtime default applies).
 */
export const SessionSettingsSchema = z.object({
  /**
   * The mode to run under — any id the session's own runtime declares, not a
   * member of {@link PermissionModeSchema} (DOR-885). This is the SAME kind of
   * value in every direction: what a request asks for, what
   * `session_metadata.permission_mode` (a plain text column) holds, and what a
   * runtime reports back. `test-mode` persists `always-allow` there today, so a
   * narrow enum here was a type lie about a row that already exists. See
   * {@link PermissionModeIdSchema} for what still validates the id — the
   * owning runtime, not this shape.
   */
  permissionMode: PermissionModeIdSchema.optional(),
  model: z.string().optional(),
  effort: EffortLevelSchema.optional(),
  fastMode: z.boolean().optional(),
});

export type SessionSettings = z.infer<typeof SessionSettingsSchema>;

/**
 * What `GET /api/sessions/{sessionId}/settings` answers: the settings STORED for a
 * session id, or `null` when nothing is stored for it.
 *
 * ## Why this read exists at all (DOR-2103)
 *
 * A settings change made BEFORE the first message creates a
 * `session_metadata` row with no runtime — the pre-launch picker's normal path
 * (DOR-812) — and until DOR-2103 no read on this server could see one. The
 * session endpoints all resolve a session out of its RUNTIME's store
 * (SDK JSONL, SDK threads, the sidecar — ADR-0310), so a session with a stored
 * row and no transcript is a 404 on `GET /api/sessions/{sessionId}` and absent from
 * `GET /api/sessions`. The person's own explicit choice was therefore invisible
 * to the screen the moment the page was reloaded, which is how the trust dial
 * came to show the operator's configured default over a level that person had
 * deliberately moved DOWN — claiming more power than the turn would run at.
 *
 * So this reads the row and nothing else. It is deliberately NOT a `Session`:
 * there is no session yet, and answering with one would mean inventing a
 * title, a `createdAt`, and — worst — a `runtime`, which for an unbound row is
 * the registry's INFERENCE rather than an owner (the exact costume DOR-1693
 * took off `PATCH`'s answer). `null` is the honest shape for "nothing stored",
 * and the caller already knows from the session list whether the conversation
 * has started.
 *
 * **Never writes.** A read that back-filled would mint a row for any id it was
 * handed, and `persistSessionRuntime` is first-write-wins, so that guess would
 * become the binding (DOR-812).
 */
export const StoredSessionSettingsResponseSchema = z
  .object({
    /** The stored row, or `null` when this id has none. */
    settings: SessionSettingsSchema.nullable(),
  })
  .openapi('StoredSessionSettingsResponse');

/** See {@link StoredSessionSettingsResponseSchema}. */
export type StoredSessionSettingsResponse = z.infer<typeof StoredSessionSettingsResponseSchema>;

export const UpdateSessionRequestSchema = SessionSettingsSchema.extend({
  title: z.string().min(1).max(200).optional(),
  /**
   * The runtime the caller believes this session will run on — a HINT, never a
   * binding.
   *
   * It exists for the one moment where the server cannot know the answer and
   * the caller can: a session that has not sent its first message has no owner
   * in `session_metadata`, so the server can only infer one. Somebody who has
   * just picked OpenCode in the runtime chip and is now picking a model from
   * OpenCode's menu knows better than that inference does, and this is how they
   * say so — otherwise the model gate judges an OpenCode model against
   * Claude Code's catalog and refuses it.
   *
   * **It cannot bind a session and cannot re-bind one.** Runtime ownership is
   * first-write-wins and belongs to the first turn (ADR-0255); nothing on this
   * route writes the `runtime` column. On a session that already has an owner
   * this field is ignored outright — the owner is a fact, and a hint does not
   * get to argue with it.
   */
  runtime: z.string().optional(),
  /**
   * The account the person picked for this session before its first message,
   * the same pick the first send carries as its launch hint — a HINT, never a
   * binding, exactly like `runtime` above.
   *
   * It only decides which menu a model is judged against: a session that will
   * launch on DorkOS credits (`dorkos-credits`) may be set only to a model
   * credits serve on its runtime's protocol, and any other session to one its
   * runtime offers. On a session whose account is already settled on disk it
   * is ignored; nothing on this route writes an account.
   */
  account: z.string().optional(),
}).openapi('UpdateSessionRequest');

export type UpdateSessionRequest = z.infer<typeof UpdateSessionRequestSchema>;

export const ForkSessionRequestSchema = z
  .object({
    /** Slice transcript up to this message ID (inclusive). If omitted, full copy. */
    upToMessageId: z.string().optional(),
    /** Custom title for the fork. If omitted, SDK derives from original title. */
    title: z.string().optional(),
  })
  .openapi('ForkSessionRequest');

export type ForkSessionRequest = z.infer<typeof ForkSessionRequestSchema>;

export const ReloadPluginsResultSchema = z
  .object({
    /** Number of commands available after reload. */
    commandCount: z.number().int(),
    /** Number of plugins loaded after reload. */
    pluginCount: z.number().int(),
    /** Number of errors encountered during reload. */
    errorCount: z.number().int(),
  })
  .openapi('ReloadPluginsResult');

export type ReloadPluginsResult = z.infer<typeof ReloadPluginsResultSchema>;

/**
 * Longest `seedContext` accepted. Room enough for a page's worth of background
 * and short enough that a paste accident — or a caller looping a whole document
 * into it — cannot quietly become most of the agent's prompt. The person cannot
 * see this text, so a runaway one is a cost nobody can spot from the UI.
 */
export const SEED_CONTEXT_MAX_LENGTH = 10_000;

// === Message disposition & the server-owned queue ===

/**
 * What a sender wants done with a message while a turn is already running
 * (spec `persistent-session-runtime`, ADR `260816-143752`).
 *
 * - `queue` — wait for the running turn to end, then run it. Always available:
 *   the SERVER owns the queue, so no runtime has to.
 * - `steer` — hand it to the agent mid-turn, so it changes course now.
 * - `stage` — put it in front of the agent as context for the turn it is
 *   already running, without asking it to change course.
 *
 * **Ignored when the session is IDLE.** With no turn open there is nothing to
 * wait behind, steer, or stage into, so every disposition means the same thing:
 * run it now. A sender never has to check whether the session is busy before
 * choosing one.
 *
 * Defaults to `queue` at every ingress — the route, the dispatcher, and the
 * store all read an absent disposition as `queue`, so a caller that says
 * nothing gets the behavior that is always supported.
 */
export const MessageDispositionSchema = z
  .enum(['queue', 'steer', 'stage'])
  .openapi('MessageDisposition');

/** What a sender asked be done with a message. See {@link MessageDispositionSchema}. */
export type MessageDisposition = z.infer<typeof MessageDispositionSchema>;

/**
 * Why a requested {@link MessageDispositionSchema} was not the one applied.
 *
 * Carried on {@link MessageDeliveryOutcomeSchema} so the cockpit can say
 * "queued instead of steered — this runtime cannot steer mid-turn" rather than
 * quietly doing something other than what was asked.
 *
 * - `unsupported` — the session's runtime does not declare the capability, so a
 *   stage folded into the next dispatch instead of reaching the transcript
 *   natively (to the person a stage landed either way; this says how).
 * - `session-idle` — no turn was running, so the message ran immediately. The
 *   one downgrade worth staying quiet about: "it ran now" is not a loss.
 * - `not-steerable` — a turn WAS running and the runtime could not join it,
 *   because the mechanism that cuts in is not under this session (the runtime's
 *   `canSteerSession`). Distinct from `session-idle`, which
 *   it used to be reported as: nothing ran early here, the message went to the
 *   back of the line, and the sender has to be told (DOR-1268).
 * - `not-stageable` — the runtime CAN stage, but the seam that does it is not
 *   under this session (the runtime's `canStageSession`), so the words were
 *   folded into the next dispatch instead of reaching the transcript now. The
 *   stage still landed. Distinct from `unsupported`, which claimed the adapter
 *   could not stage at all and so contradicted its own declared capability on
 *   every default claude-code install (DOR-1307).
 * - `turn-owned-elsewhere` — a turn IS open (checked against the session's own
 *   projection, never assumed) and a DIFFERENT caller started it, so this sender
 *   may not write into it: a steer is a write, gated by the same lock a send
 *   passes. The caller need not be another window — a room, an MCP client and an
 *   embedded surface all hold the lock under their own ids — so nothing built on
 *   this may name one. The message waits in the queue instead. It replaced
 *   `no-open-turn`, which folded this together with "the turn had ended" and so
 *   let the cockpit tell a person their task had finished while it was visibly
 *   running (DOR-1315).
 * - `pending-interaction` — the turn is waiting on a person (a permission ask,
 *   a question), and delivering into that would answer something nobody was
 *   asked.
 */
export const DispositionDowngradeReasonSchema = z
  .enum([
    'unsupported',
    'session-idle',
    'not-steerable',
    'not-stageable',
    'turn-owned-elsewhere',
    'pending-interaction',
  ])
  .openapi('DispositionDowngradeReason');

/** Why a disposition was downgraded. See {@link DispositionDowngradeReasonSchema}. */
export type DispositionDowngradeReason = z.infer<typeof DispositionDowngradeReasonSchema>;

/**
 * What actually happened to an accepted message — the receipt every ingress
 * returns and every `queue_update` carries.
 *
 * `requested` and `applied` are both present, always, even when they match:
 * a consumer decides whether to say anything by comparing them, never by the
 * presence of a field.
 */
export const MessageDeliveryOutcomeSchema = z
  .object({
    /** Server-minted id for the message this outcome is about. */
    messageId: z.string(),
    /** What the sender asked for. */
    requested: MessageDispositionSchema,
    /** What the server did. Equal to `requested` when nothing was downgraded. */
    applied: MessageDispositionSchema,
    /** Why they differ; absent when they do not. */
    degradedBecause: DispositionDowngradeReasonSchema.optional(),
  })
  .openapi('MessageDeliveryOutcome');

/** What happened to an accepted message. See {@link MessageDeliveryOutcomeSchema}. */
export type MessageDeliveryOutcome = z.infer<typeof MessageDeliveryOutcomeSchema>;

/**
 * Which of the five endings a stop request reached (spec
 * `runtime-interrupt-receipts` §1).
 *
 * Every stop-shaped verb in DorkOS — the composer's Stop, a room's halt, a task
 * run's stop, the stall watchdog — used to answer with a boolean, and that
 * boolean was `true` for two endings that are not the same ending and `false`
 * for three more that are not the same as each other. These five are the
 * distinctions a person actually needs after pressing Stop:
 *
 * - `acked` — the agent itself confirmed the stop and wound down.
 * - `closed` — DorkOS ended the process or the turn after the graceful path
 *   failed. **This is a success, not a failure:** the turn is over and the
 *   person got what they asked for. What they lost is the agent's own wind-down
 *   — its transcript marker, its terminal reason, a warm process — which is
 *   worth one sentence of UI and is not an error state.
 * - `not-running` — there was no turn to stop. Nothing failed.
 * - `unconfirmed` — the request went out; the runtime cannot say whether it
 *   landed, and the turn may still be running. **Press it again.**
 * - `failed` — the stop could not be delivered and nothing ended the turn.
 *
 * A sixth ending would be a new spec, not a free-form `detail` string.
 */
export const InterruptOutcomeSchema = z
  .enum(['acked', 'closed', 'not-running', 'unconfirmed', 'failed'])
  .openapi('InterruptOutcome');

/** Which of the five endings a stop reached. See {@link InterruptOutcomeSchema}. */
export type InterruptOutcome = z.infer<typeof InterruptOutcomeSchema>;

/**
 * Why a stop ended where it did, when the outcome alone does not say it.
 *
 * - `no-open-turn` — `not-running`: nothing was in flight.
 * - `ack-timeout` — `closed` | `unconfirmed`: nothing answered inside the
 *   runtime's own bound.
 * - `refused` — `closed`: the runtime answered with a failure.
 * - `stdin-ended` — `closed`: the graceful path was known-undeliverable, so it
 *   was skipped rather than spending the bound proving it again.
 * - `runtime-declined` — `unconfirmed`: the runtime answered "no" with the turn
 *   still open.
 * - `delivery-failed` — `failed`: the call threw.
 */
export const InterruptReasonSchema = z
  .enum([
    'no-open-turn',
    'ack-timeout',
    'refused',
    'stdin-ended',
    'runtime-declined',
    'delivery-failed',
  ])
  .openapi('InterruptReason');

/** Why a stop ended where it did. See {@link InterruptReasonSchema}. */
export type InterruptReason = z.infer<typeof InterruptReasonSchema>;

/**
 * What a stop request concluded — the receipt every stop-shaped verb returns.
 *
 * One shape serves the composer's Stop, a room's halt, a task run's stop and the
 * stall watchdog, and every runtime maps its own stop path onto it (spec
 * `runtime-interrupt-receipts` §4, gated by `runtimeConformance`).
 *
 * Read it through {@link turnEnded} and {@link worthRetrying} rather than by
 * string equality, so a caller never re-derives the vocabulary.
 */
export const InterruptReceiptSchema = z
  .object({
    /** Which of the five endings the stop reached. */
    outcome: InterruptOutcomeSchema,
    /** Present whenever it adds information the outcome does not carry. */
    reason: InterruptReasonSchema.optional(),
    /**
     * Which runtime answered — the receipt travels across runtimes (ADR-0310),
     * so the surface that reports it can name the one that did not confirm.
     *
     * The `AgentRuntime.type` of the adapter that produced it, verbatim.
     */
    runtime: z.string(),
  })
  .openapi('InterruptReceipt');

/** What a stop request concluded. See {@link InterruptReceiptSchema}. */
export type InterruptReceipt = z.infer<typeof InterruptReceiptSchema>;

/**
 * Whether DorkOS observed the turn end.
 *
 * True for the three endings where there is nothing left running: the agent
 * acked, DorkOS closed it, or there was no turn in the first place. This is the
 * predicate that decides whether a surface may say "stopped" — the
 * **stop-requested rule**: "stopped" is only ever said about an ending DorkOS
 * observed, and everything else says "stop requested".
 *
 * @param receipt - The receipt a stop-shaped verb answered with
 */
export function turnEnded(receipt: InterruptReceipt): boolean {
  return (
    receipt.outcome === 'acked' || receipt.outcome === 'closed' || receipt.outcome === 'not-running'
  );
}

/**
 * Whether pressing Stop again is the move.
 *
 * True for the two endings that leave the turn open: the runtime declined
 * (`unconfirmed`) or the call never landed (`failed`). Exactly the complement of
 * {@link turnEnded}, stated separately because the two read at opposite call
 * sites and neither should be written as the negation of the other by hand.
 *
 * @param receipt - The receipt a stop-shaped verb answered with
 */
export function worthRetrying(receipt: InterruptReceipt): boolean {
  return receipt.outcome === 'unconfirmed' || receipt.outcome === 'failed';
}

/**
 * Why a queued message is waiting on the agent's own background work rather
 * than on a turn (spec `warm-process-lifecycle` D2a, DOR-2065).
 *
 * Running it now would restart the agent — it has to move folders, pick up new
 * instructions or new settings — and the agent is still running helpers,
 * Monitors or background commands that the restart would end. So the message
 * waits until that work is done, or until the person chooses Switch now, or
 * until `releaseAt`, when it runs regardless.
 */
export const QueuedWaitingOnSchema = z
  .object({
    /**
     * `background-work`: the agent's own work, which running it now would end.
     * `computer-busy`: every agent program on the computer is in use. It starts
     * once one is free, and is given up at `releaseAt`; `holding` is all zeros.
     */
    reason: z.enum(['background-work', 'computer-busy']),
    /** What is still running, by kind. */
    holding: z.object({
      /** Helper agents. */
      agents: z.number().int().nonnegative(),
      /** Background commands (shells). */
      shells: z.number().int().nonnegative(),
      /** Anything else running: a Monitor, or a task kind DorkOS does not name. */
      other: z.number().int().nonnegative(),
    }),
    /**
     * What the switch would change, as launch-setting names (`cwd`,
     * `agentIdentity`, `systemPromptAppend`, …). The client turns these into
     * words; an unknown name reads as "new settings".
     */
    pins: z.array(z.string()),
    /** The folder the agent is moving to, by its last path segment, when `cwd` is a pin. */
    targetFolderName: z.string().optional(),
    /**
     * What the agent is doing, when the counts above are all zero: a helper's
     * report still owed (`delivery-owed`), a question waiting on the person
     * (`waiting-on-person`), a reminder the agent set (`timer-pending`), the
     * agent's next step begun and not yet speaking (`segment-starting`), or a
     * turn still open. A string rather than an
     * enum, so a reason added later reads as "busy" on an older client.
     */
    because: z.string().optional(),
    /** When the work began, as epoch ms. */
    since: z.number(),
    /** When the message runs anyway, ending the work, as epoch ms. */
    releaseAt: z.number(),
  })
  .openapi('QueuedWaitingOn');

/** See {@link QueuedWaitingOnSchema}. */
export type QueuedWaitingOn = z.infer<typeof QueuedWaitingOnSchema>;

/** One message waiting to be dispatched to a session. */
export const QueuedMessageSchema = z
  .object({
    /** Server-minted id; the same id the delivery outcome correlates on. */
    id: z.string(),
    /**
     * The person's words, pristine — context injection never mutates them. On
     * a row another chat sent, the senders' words joined, never the envelope
     * the model is handed (DOR-3060); {@link fromChats} says who sent them.
     */
    content: z.string(),
    /** The disposition as REQUESTED, not as applied. */
    disposition: MessageDispositionSchema,
    /** Epoch ms the message was accepted. */
    enqueuedAt: z.number(),
    /** The client that enqueued it, so a window can tell its own from another's. */
    enqueuedBy: z.string(),
    /**
     * True for a `web-` queue row not marked `heldToDefault`
     * in the store. Missing means no.
     */
    canRestoreToComposer: z.boolean().optional(),
    /**
     * Present while this message is held for the agent's background work
     * (DOR-2065). The rows behind it wait too, in order.
     */
    waitingOn: QueuedWaitingOnSchema.optional(),
    /**
     * Present when other chats sent this row (`enqueuedBy` starts `chat:`): one
     * entry per message, in the order they were sent (DOR-3060).
     */
    fromChats: z.array(QueuedChatEntrySchema).optional(),
    /**
     * True for a restored draft (spec `turns-survive-restarts` §4.6, §7.3): a
     * turn started with these words, DorkOS restarted before the runtime read
     * them, and they came back. It never runs by itself. Sending it starts a
     * new turn and uses the row up; removing it discards the draft. Missing
     * means the row is waiting in line.
     */
    restored: z.boolean().optional(),
    /** The restored row has exact command input available on the chat history route. */
    packageCommandRestored: z.literal(true).optional(),
    /**
     * A restored draft of a chat on another computer: why its words came back
     * (the home lost touch with that computer, it restarted, or it kept
     * failing to start them) and the name
     * the home gave it (spec `space-computer-contract` §5.2, W17). `computer_busy`:
     * any chat, when no agent program came free for the words in a day.
     */
    restoredFrom: z
      .object({
        why: z.enum(['lost_contact', 'computer_restarted', 'start_failed', 'computer_busy']),
        /** Absent when the home keeps no record of that computer. */
        computerName: z.string().optional(),
      })
      .optional(),
    /**
     * True once that computer said, too late, that the agent did answer these
     * words. The draft stays, and is never sent by itself.
     */
    answeredLate: z.literal(true).optional(),
  })
  .openapi('QueuedMessage');

/** One message waiting on a session's queue. See {@link QueuedMessageSchema}. */
export type QueuedMessage = z.infer<typeof QueuedMessageSchema>;

/** A composer Stop, with the words it took off the queue. */
export const InterruptSessionResponseSchema = z.object({
  receipt: InterruptReceiptSchema,
  cancelledQueued: z.array(QueuedMessageSchema),
  /** The source kept the request and has no answer from the computer yet. */
  pendingConfirmation: z
    .literal(true)
    .optional()
    .describe(
      'The Stop is saved and still needs confirmation. The compatibility receipt names no adapter.'
    ),
});

/** The composer Stop response. */
export type InterruptSessionResponse = z.infer<typeof InterruptSessionResponseSchema>;

/** Opaque identity for the current installed command in one workspace. */
export const PackageCommandReferenceSchema = z.string().regex(/^[a-f0-9]{64}$/u);

const PackageCommandUploadSchema = z
  .object({
    filename: z
      .string()
      .max(255)
      .regex(/^[a-f0-9]{8}-[A-Za-z0-9._-]+$/u),
    digest: PackageCommandReferenceSchema.optional(),
  })
  .strict();

/** A workspace upload named and verified when the person sent a command. */
export const PackageCommandAttachmentSchema = PackageCommandUploadSchema.required();

/** A bounded list of verified uploads the command originally carried. */
export const PackageCommandAttachmentsSchema = z.array(PackageCommandAttachmentSchema).max(50);

/** A verified upload, identified by its generated filename and original bytes. */
export type PackageCommandAttachment = z.infer<typeof PackageCommandAttachmentSchema>;

/** Original input for an explicitly chosen command in one chat. */
export const PackageCommandRetryInputSchema = z
  .object({
    content: z.string(),
    name: z.string().min(1),
    reference: PackageCommandReferenceSchema,
    attachments: PackageCommandAttachmentsSchema.optional(),
  })
  .openapi('PackageCommandRetryInput');

/** The original input an authenticated person can resubmit. */
export type PackageCommandRetryInput = z.infer<typeof PackageCommandRetryInputSchema>;

/**
 * An installed command a person's message names (DOR-4440): `typed` when the
 * words start with it, `selected` with the revision the menu listed. It never
 * carries the command's text; the server reads that through the runtimes'
 * package-command source.
 */
export const PackageCommandRequestSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('typed') }).strict(),
  z
    .object({
      kind: z.literal('selected'),
      reference: PackageCommandReferenceSchema,
      attachments: z.array(PackageCommandUploadSchema).max(50).optional(),
      /** Consume this exact restored command draft with the new queue row. */
      restoredMessageId: z.string().min(1).max(256).optional(),
    })
    .strict(),
]);

export const SendMessageRequestSchema = z
  .object({
    content: z.string().min(1, 'content is required'),
    cwd: z.string().optional(),
    /** Optional installed-command intent from the ordinary person composer. */
    packageCommand: PackageCommandRequestSchema.optional(),
    /**
     * Start a new session under this id if none exists yet. Without it, an id
     * this server does not know is a `404 SESSION_NOT_FOUND` and nothing is
     * started, so a stale or mistyped id can never open a stranger session
     * (DOR-2712). Harmless on a session that exists: the message feeds it.
     */
    create: z.boolean().optional(),
    correlationId: z.string().uuid().optional(),
    clientMessageId: z.string().optional(),
    /** Neutral client-sourced context signals (ui_state, queued). Server derives git_status/env. */
    context: z.lazy(() => ClientContextSchema).optional(),
    /**
     * Explicit runtime hint for session ownership. Used on the first message
     * only — subsequent calls for the same `sessionId` ignore this field (the
     * stored `session_metadata` row wins). Priority: `runtime` > agent-manifest
     * `runtime` field > server default. See ADR 0255.
     */
    runtime: z.string().optional(),
    /**
     * A Claude Code account registry ID can select the account for the first
     * launch. When no registered account is selected, the existing account
     * ladder applies (ADR 260821-205323).
     *
     * A person's explicit `doe:<id>` picks a named DorkOS profile. A subsequent
     * message can omit the hint or name the same profile.
     */
    account: z.string().min(1).optional(),
    /**
     * Exact registered agent directory selected for this session. The server
     * verifies it against Mesh and records it on the first message only.
     */
    agentPath: z.string().optional(),
    /**
     * Opt-in (DOR-84): bind this turn to a server-managed workspace keyed by this
     * unit-of-work id (issue id / spec slug). When set, the server
     * provisions-or-reuses the workspace from the supplied `cwd` (the source repo)
     * and runs the turn with `cwd = workspace.path` and the allocated port block.
     * Absent → behavior is unchanged (the supplied `cwd` is used directly).
     */
    workspaceKey: z.string().optional(),
    /** Provider for a newly-provisioned workspace; defaults to server config. */
    workspaceProvider: z.enum(['worktree', 'clone']).optional(),
    /**
     * Background for THIS turn that the agent reads and the person never sees —
     * see `SeedContextData` in `additional-context.ts` for what it is for and
     * what it is not.
     *
     * It rides the neutral context bag (ADR-0273), never `content`: the prompt
     * is the person's message byte for byte, so anything DorkOS or a launching
     * surface has to say about it belongs out-of-band. Every runtime delivers it
     * and every runtime keeps it out of rendered history.
     *
     * Empty is a caller bug, not "inject nothing" — the block would still be
     * rendered and would still cost the model attention, so it is refused.
     */
    seedContext: z.string().min(1).max(SEED_CONTEXT_MAX_LENGTH).optional(),
    /**
     * What to do when the session is already working. Absent means `queue`, the
     * disposition every runtime supports because the server owns the queue.
     */
    disposition: MessageDispositionSchema.optional(),
  })
  .openapi('SendMessageRequest');

export type SendMessageRequest = z.infer<typeof SendMessageRequestSchema>;

/** Optional body fields carried by a browser chat message. */
export type BrowserMessageOptions = Pick<
  SendMessageRequest,
  | 'create'
  | 'packageCommand'
  | 'clientMessageId'
  | 'context'
  | 'runtime'
  | 'agentPath'
  | 'account'
  | 'seedContext'
  | 'disposition'
>;

/**
 * The `202 Accepted` body for `POST /api/sessions/:id/messages` (ADR-0264,
 * spec `persistent-session-runtime` §3.3).
 *
 * The POST is trigger-only AND accept-only: it never waits for the turn ahead
 * of it, so a `202` means "the server has this message", not "the turn is
 * running". This body cannot say which of the two it was: `queuePosition`
 * reads `1` both when the turn started immediately and when the message
 * became the sole entry in a queue behind a still-running turn, and `outcome`
 * carries the requested/applied disposition, not whether a turn began.
 * `turn_start` on `GET /:id/events` is the only signal that this message's
 * turn actually started.
 *
 * `sessionId` is the CANONICAL session id, best effort: for a brand-new session
 * it is the real id assigned during the turn (it differs from the
 * client-supplied id), so the client re-keys its URL and its `/events`
 * subscription to it (DOR-74). A message accepted onto the queue is answered
 * before any turn of its own has run, so this is whatever id the runtime already
 * resolves to — which for a session with a queue is always the canonical one,
 * because a queue means a turn has already run.
 */
export const SendMessageResponseSchema = SendMessageReceiptSchema.extend({
  outcome: MessageDeliveryOutcomeSchema,
}).openapi('SendMessageResponse');

export type SendMessageResponse = z.infer<typeof SendMessageResponseSchema>;

/**
 * The `202 Accepted` body for the trigger routes that answer with the session id
 * alone — `POST /:id/ui-action` and `POST /:id/command-intents/:intent`.
 *
 * Deliberately NOT {@link SendMessageResponseSchema}: neither carries a queue
 * receipt. A command intent is never queued as a person's words (it is not
 * words), and a widget action still refuses rather than waits.
 */
export const SessionTriggerResponseSchema = z
  .object({
    sessionId: z
      .string()
      .describe('Canonical session id; differs from the request id for a new session'),
  })
  .openapi('SessionTriggerResponse');

export type SessionTriggerResponse = z.infer<typeof SessionTriggerResponseSchema>;

/** A session's queue, head first. The body of `GET /api/sessions/:id/queue`. */
export const SessionQueueResponseSchema = z
  .object({
    queue: z.array(QueuedMessageSchema),
  })
  .openapi('SessionQueueResponse');

export type SessionQueueResponse = z.infer<typeof SessionQueueResponseSchema>;

/**
 * Where a queued message should be moved to: immediately before, or immediately
 * after, another message in the SAME session's queue.
 *
 * An anchor rather than an index, because an index means something different to
 * every window the moment anyone else edits the queue — and two windows editing
 * one queue is the case this whole surface exists for.
 */
export const QueueMoveTargetSchema = z
  .union([z.object({ before: z.string() }).strict(), z.object({ after: z.string() }).strict()])
  .openapi('QueueMoveTarget');

export type QueueMoveTarget = z.infer<typeof QueueMoveTargetSchema>;

/**
 * The body of `PATCH /api/sessions/:id/queue/:messageId` — edit the words, move
 * the message, or both in one call.
 *
 * A body that asks for neither is refused rather than treated as a no-op: it can
 * only be a caller bug, and answering `200` to it would hide the bug behind a
 * response that looks like it worked.
 */
export const UpdateQueuedMessageRequestSchema = z
  .object({
    /** The replacement words, stored pristine. */
    content: z.string().min(1).optional(),
    /** Where to move it, relative to another message in the same queue. */
    move: QueueMoveTargetSchema.optional(),
  })
  .refine((body) => body.content !== undefined || body.move !== undefined, {
    message: 'content or move is required',
  })
  .openapi('UpdateQueuedMessageRequest');

export type UpdateQueuedMessageRequest = z.infer<typeof UpdateQueuedMessageRequestSchema>;

/**
 * The body of a successful queue edit: the message as it now stands, and the
 * whole queue around it.
 *
 * The whole queue, always — the same choice `queue_update` makes on the stream.
 * A move changes other messages' places, so answering with the edited message
 * alone would leave the caller holding an order it cannot trust.
 */
export const UpdateQueuedMessageResponseSchema = z
  .object({
    message: QueuedMessageSchema,
    queue: z.array(QueuedMessageSchema),
  })
  .openapi('UpdateQueuedMessageResponse');

export type UpdateQueuedMessageResponse = z.infer<typeof UpdateQueuedMessageResponseSchema>;

/** The successful result of sending a queued chat message now. */
export const SteerQueuedChatMessageResponseSchema = z
  .discriminatedUnion('outcome', [
    z.object({ outcome: z.literal('steered') }),
    z.object({
      outcome: z.literal('moved-to-front'),
      reason: z.enum(['no-running-turn', 'steer-not-allowed', 'steer-did-not-land']),
    }),
  ])
  .openapi('SteerQueuedChatMessageResponse');

/** See {@link SteerQueuedChatMessageResponseSchema}. */
export type SteerQueuedChatMessageResponse = z.infer<typeof SteerQueuedChatMessageResponseSchema>;

/**
 * Longest deny reason accepted. Generous enough for a couple of sentences of
 * context and short enough that a paste accident cannot flood the agent's
 * next prompt.
 */
export const DENY_REASON_MAX_LENGTH = 1_000;

/**
 * Which tools an accepted "Always Allow" on an MCP tool's card covers (DOR-4101).
 *
 * - `tool` — the one tool on the card.
 * - `server` — the runtime offered a bare `mcp__{server}` rule: every tool that
 *   server has, including ones it adds later. The card then asks which the
 *   person meant, and "Just {tool}" narrows the rule before it is written.
 *
 * Absent on a card that is not an MCP tool's, or offers no Always Allow.
 */
export const AlwaysAllowBreadthSchema = z.enum(['tool', 'server']).openapi('AlwaysAllowBreadth');

export type AlwaysAllowBreadth = z.infer<typeof AlwaysAllowBreadthSchema>;

/** Character cap for ui-action identifier fields (`actionId`, `widgetId`). */
export const UI_ACTION_ID_MAX_LENGTH = 200;
/** Character cap for the forwarded widget title. */
export const UI_ACTION_TITLE_MAX_LENGTH = 300;
/** Cap (UTF-16 code units) for the SERIALIZED ui-action payload. */
export const UI_ACTION_PAYLOAD_MAX_LENGTH = 8_192;

/**
 * Request body for `POST /api/sessions/:id/ui-action` — the generative-UI
 * interactivity return channel (spec gen-ui-tier1 §3). A click on an `agent`-kind
 * widget action POSTs this; the server injects a structured `<ui_action>` block as
 * the next user turn so the agent knows what was interacted with.
 *
 * `payload` already has any enclosing `form`'s field values merged in client-side.
 * `widgetTitle` is forwarded (not derivable server-side — the widget lives in the
 * transcript) so the injected block can name the widget for the agent.
 *
 * Every field feeds the injected turn prompt (post-sanitization), so all of them
 * are bounded: scalar fields by length caps, `payload` by its serialized size
 * ({@link UI_ACTION_PAYLOAD_MAX_LENGTH}).
 */
export const UiActionRequestSchema = z
  .object({
    /** Optional id of the widget instance the action fired from (diagnostics/correlation). */
    widgetId: z.string().max(UI_ACTION_ID_MAX_LENGTH).optional(),
    /** The action's stable id (`WidgetAction.id`) — tells the agent which control fired. */
    actionId: z.string().min(1).max(UI_ACTION_ID_MAX_LENGTH),
    /** Action payload; form field values are merged in client-side before the POST. */
    payload: z
      .record(z.string(), z.unknown())
      .optional()
      .refine(
        (payload) =>
          payload === undefined || JSON.stringify(payload).length <= UI_ACTION_PAYLOAD_MAX_LENGTH,
        { message: `payload exceeds ${UI_ACTION_PAYLOAD_MAX_LENGTH} serialized characters` }
      ),
    /** The widget document `title`, forwarded so the agent knows which widget was used. */
    widgetTitle: z.string().max(UI_ACTION_TITLE_MAX_LENGTH).optional(),
    /** Optional working-directory override, mirroring the message trigger. */
    cwd: z.string().optional(),
    /**
     * One click's own id, minted by the app once per click and sent again on a
     * retry, so the same click starts at most one turn. Absent, the server
     * mints one for the request.
     */
    eventId: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,64}$/u)
      .optional(),
  })
  .openapi('UiActionRequest');

export type UiActionRequest = z.infer<typeof UiActionRequestSchema>;

// === MCP Apps (SEP-1865) resource fetch ===

/**
 * Iframe feature-policy permissions an MCP App may declare. Named as the
 * `allow`-attribute directives they map to (`allow="camera; microphone"`), so
 * the client can pass them straight through. The default is none — an app that
 * declares nothing gets no elevated capabilities.
 */
export const McpAppPermissionSchema = z
  .enum(['camera', 'microphone', 'geolocation', 'clipboard-write'])
  .openapi('McpAppPermission');

export type McpAppPermission = z.infer<typeof McpAppPermissionSchema>;

/**
 * Request body for `POST /api/sessions/:id/mcp-app/resource`. The client sends
 * only the server name + `ui://` URI; the stdio/http connection config never
 * leaves the server (ADR `260708-141143`).
 */
export const McpAppResourceRequestSchema = z
  .object({
    /** MCP server that owns the resource. Must be in the session's MCP set. */
    serverName: z.string().min(1),
    /** The `ui://` resource URI to read. Scheme enforced server-side. */
    uri: z.string().min(1),
  })
  .openapi('McpAppResourceRequest');

export type McpAppResourceRequest = z.infer<typeof McpAppResourceRequestSchema>;

/**
 * Response for `POST /api/sessions/:id/mcp-app/resource` — the fetched app
 * resource plus the sandbox metadata the client needs to frame it. Exactly one
 * of `text` / `blob` is present (text for HTML apps, blob for binary payloads).
 */
export const McpAppResourceResponseSchema = z
  .object({
    /** Resource mime type, e.g. `text/html;profile=mcp-app`. */
    mimeType: z.string(),
    /** UTF-8 resource body (HTML apps). Mutually exclusive with `blob`. */
    text: z.string().optional(),
    /** Base64 resource body (binary). Mutually exclusive with `text`. */
    blob: z.string().optional(),
    /** Content-Security-Policy the app declared (`_meta['ui/csp']`), if any. */
    csp: z.string().optional(),
    /** Feature-policy permissions the app declared. Empty ⇒ no elevated caps. */
    permissions: z.array(McpAppPermissionSchema).default([]),
  })
  .openapi('McpAppResourceResponse');

export type McpAppResourceResponse = z.infer<typeof McpAppResourceResponseSchema>;

export const ElicitationModeSchema = z.enum(['form', 'url']).openapi('ElicitationMode');
export type ElicitationMode = z.infer<typeof ElicitationModeSchema>;

export const ElicitationActionSchema = z
  .enum(['accept', 'decline', 'cancel'])
  .openapi('ElicitationAction');
export type ElicitationAction = z.infer<typeof ElicitationActionSchema>;

/** Several tool calls answered at once, with no reason. */
const ToolCallIdsSchema = z.array(z.string()).min(1);

/**
 * One answer to what a chat's turn waits on (`POST /api/sessions/{sessionId}/answers`),
 * named by `kind` as the hub's `/answers` and the session relay name theirs. One kind
 * per body: a field only another kind carries is refused, so a body never means two things.
 *
 * - `approve`, `deny`: one tool call. `alwaysAllow` resolves as "Always Allow", and
 *   `alwaysAllowBreadth` is the pick on a card that could cover a whole MCP server
 *   (DOR-4101). `reason` is the person's own words, sent to the agent with the denial.
 * - `approve-batch`, `deny-batch`: several tool calls at once.
 * - `answer`: an AskUserQuestion's answers. `elicitation`: an MCP server's form.
 */
export const SessionAnswerRequestSchema = z
  .discriminatedUnion('kind', [
    z.strictObject({
      kind: z.literal('approve'),
      toolCallId: z.string(),
      alwaysAllow: z.boolean().optional(),
      alwaysAllowBreadth: AlwaysAllowBreadthSchema.optional(),
    }),
    z.strictObject({
      kind: z.literal('deny'),
      toolCallId: z.string(),
      reason: z.string().max(DENY_REASON_MAX_LENGTH).optional(),
    }),
    z.strictObject({ kind: z.literal('approve-batch'), toolCallIds: ToolCallIdsSchema }),
    z.strictObject({ kind: z.literal('deny-batch'), toolCallIds: ToolCallIdsSchema }),
    z.strictObject({
      kind: z.literal('answer'),
      toolCallId: z.string(),
      answers: z.record(z.string(), z.string()),
    }),
    z.strictObject({
      kind: z.literal('elicitation'),
      interactionId: z.string(),
      action: ElicitationActionSchema,
      content: z.record(z.string(), z.unknown()).optional(),
    }),
  ])
  .openapi('SessionAnswerRequest');

export type SessionAnswerRequest = z.infer<typeof SessionAnswerRequestSchema>;

export const ListSessionsQuerySchema = PageQuerySchema.extend({
  cwd: z.string().optional(),
  /**
   * Filter the list to sessions owned by a single runtime type (e.g.
   * `'claude-code'`). Must name a runtime registered on the server —
   * unknown types are rejected with a 400 `UNKNOWN_RUNTIME`.
   */
  runtime: z.string().optional(),
}).openapi('ListSessionsQuery');

export type ListSessionsQuery = z.infer<typeof ListSessionsQuerySchema>;

/**
 * A per-runtime failure surfaced by session-list aggregation (ADR-0310).
 * A runtime whose `listSessions` rejects or times out contributes one warning
 * and zero sessions instead of failing the whole request.
 */
export const SessionListWarningSchema = z
  .object({
    /** Runtime type that failed to list (e.g. `'codex'`). */
    runtime: z.string(),
    /** Human-readable failure reason. */
    message: z.string(),
    /**
     * The Claude account root this failure belongs to, when the runtime reads
     * SEVERAL stores and only one of them failed (spec `claude-code-accounts`).
     * Absent when the whole runtime failed, which is every other runtime.
     *
     * Load-bearing for the UI, not decoration: claude-code pushes one warning
     * per unreadable account and tags them all `runtime: 'claude-code'`, so
     * without this two unreadable accounts render as two identical sentences
     * under one React key. The account is what tells them apart.
     */
    account: z.string().optional(),
  })
  .openapi('SessionListWarning');

export type SessionListWarning = z.infer<typeof SessionListWarningSchema>;

/**
 * Response envelope for `GET /api/sessions` (ADR-0310).
 *
 * An envelope rather than a bare `Session[]` because the list is aggregated
 * across every registered runtime with graceful per-runtime degradation, and
 * the partial-failure `warnings[]` must travel in-band: an HTTP header would
 * be invisible to the Direct (in-process) transport, which shares this type.
 * `warnings` is omitted entirely when every runtime listed successfully.
 */
export const SessionListResponseSchema = z
  .object({
    /** One page, merged across runtimes, latest activity first (`updatedAt`, then id). */
    sessions: z.array(SessionSchema),
    nextCursor: nextCursorOutput,
    /** Present only when at least one runtime failed or timed out. */
    warnings: z.array(SessionListWarningSchema).optional(),
    /**
     * Usage for each Claude account the listed sessions run on, so a list
     * can draw every account's windows without a second request. Absent
     * when the server has no account usage to report.
     */
    accountUsage: z.array(AccountUsageSchema).optional(),
  })
  .openapi('SessionListResponse');

export type SessionListResponse = z.infer<typeof SessionListResponseSchema>;

/**
 * Query for `GET /api/sessions/recent` (DOR-329): one page of the most-recent
 * sessions across all agents, in the one paging shape (`cursor`, `limit`).
 */
export const RecentSessionsQuerySchema = PageQuerySchema.extend({
  /**
   * The first page also returns every chat you touched at or after this
   * ISO-8601 time ({@link SessionSchema}'s `lastTouchedByYouAt`), beyond
   * `limit`, and later pages leave them out (spec `your-activity-first` D6).
   * The sidebar passes the start of its day, so no window drops today's chats.
   */
  touchedSince: z.string().datetime({ offset: true }).optional(),
}).openapi('RecentSessionsQuery');

export type RecentSessionsQuery = z.infer<typeof RecentSessionsQuerySchema>;

/**
 * Response envelope for `GET /api/sessions/recent` (DOR-329, ADR-0310).
 *
 * `sessions` are one page of the sessions merged across every registered agent,
 * latest `updatedAt` first (then id); `nextCursor` goes on to the next page.
 * `agentActivity` maps each agent's `projectPath` to its latest session
 * `updatedAt` (ISO string), computed before the trim so it is complete even for
 * agents with no session in the top `limit` — it powers the client's per-group
 * "Recent activity" sort. `warnings` carries per-runtime degradation
 * (ADR-0310), aggregated across the fan-out.
 */
export const RecentSessionsResponseSchema = z
  .object({
    sessions: z.array(SessionSchema),
    nextCursor: nextCursorOutput,
    agentActivity: z.record(z.string(), z.string()),
    warnings: z.array(SessionListWarningSchema).optional(),
  })
  .openapi('RecentSessionsResponse');

export type RecentSessionsResponse = z.infer<typeof RecentSessionsResponseSchema>;

/**
 * Query for `GET /api/sessions/daily-counts` (DOR-1039): how many days of
 * machine-wide session counts to return, ending today. Coerced from the query
 * string and validated to 1-31 (default 7); out-of-range values are rejected
 * (400).
 */
export const SessionDailyCountsQuerySchema = z
  .object({
    days: z.coerce.number().int().min(1).max(31).default(7),
  })
  .openapi('SessionDailyCountsQuery');

export type SessionDailyCountsQuery = z.infer<typeof SessionDailyCountsQuerySchema>;

/**
 * Response envelope for `GET /api/sessions/daily-counts` (DOR-1039, ADR-0310).
 *
 * `dailyCounts` holds exactly `days` entries, oldest day first, counting the
 * sessions STARTED that day across every registered agent — the machine-wide
 * scope the activity feed is drawn at, not the caller's currently selected
 * project. A session is counted on the day it was created, so one started last
 * month and resumed today is not in this week. Days are the server's local days.
 *
 * `warnings` carries per-runtime degradation. When it is non-empty the counts
 * are a FLOOR, not a total: a runtime that could not be read contributed zero
 * sessions, so a reader that prints the number as a total is guessing.
 */
export const SessionDailyCountsResponseSchema = z
  .object({
    /** Window width the counts cover, in days. */
    days: z.number().int(),
    /** One count per day, oldest first; the last entry is today. */
    dailyCounts: z.array(z.number().int()),
    /** Present only when at least one runtime failed or timed out. */
    warnings: z.array(SessionListWarningSchema).optional(),
  })
  .openapi('SessionDailyCountsResponse');

export type SessionDailyCountsResponse = z.infer<typeof SessionDailyCountsResponseSchema>;

export const CommandsQuerySchema = z
  .object({
    refresh: z.enum(['true', 'false']).optional(),
    cwd: z.string().optional(),
    sessionId: z.string().optional(),
    runtime: z.string().optional(),
  })
  .openapi('CommandsQuery');

export type CommandsQuery = z.infer<typeof CommandsQuerySchema>;

// === SSE Event Types ===

const ToolCallStatusSchema = z.enum(['pending', 'running', 'complete', 'error']);

/**
 * Reference to an MCP App (SEP-1865) `ui://` resource carried on a tool call /
 * tool result — the interactive HTML app an MCP server wants the host to render
 * for this tool's output.
 *
 * Populated only for the claude-code runtime, and only via the text-parse
 * fallback (spec `mcp-apps-host` §0/§2.2): the Claude Agent SDK strips `_meta`
 * and flattens structured resource blocks to text, so the host recovers just
 * the `ui://` URI. `preferredDisplayMode` lived in the stripped `_meta.ui` and
 * is therefore currently never recovered — it defaults to `inline` at render.
 */
export const McpAppRefSchema = z
  .object({
    /** The `ui://` resource URI the host fetches (server-side) and renders. */
    resourceUri: z.string(),
    /** Server-preferred surface. Absent under the text-parse fallback. */
    preferredDisplayMode: z.enum(['inline', 'fullscreen', 'pip']).optional(),
  })
  .openapi('McpAppRef');

export type McpAppRef = z.infer<typeof McpAppRefSchema>;

export const ToolCallEventSchema = z
  .object({
    toolCallId: z.string(),
    toolName: z.string(),
    input: z.string().optional(),
    result: z.string().optional(),
    ...TimingFields,
    status: ToolCallStatusSchema,
    /** MCP App reference when this tool result carries a `ui://` app (claude-code only). */
    ui: McpAppRefSchema.optional(),
  })
  .openapi('ToolCallEvent');

export type ToolCallEvent = z.infer<typeof ToolCallEventSchema>;

/**
 * How far an accepted "Always Allow" actually reaches.
 *
 * The button forwards the runtime's own permission suggestions verbatim, and
 * some of those write a settings FILE rather than a session row — so one click
 * on one card can outlive the conversation it was answered in. This is the card
 * saying which before the click, not a limit on the grant (DOR-1462):
 *
 * - `session` — only this conversation, gone when it ends.
 * - `project` — this project's settings, so every future session here.
 * - `user` — the operator's own global settings: every Claude session anywhere.
 *
 * Optional on the wire, and absent whenever a runtime has nothing to say: a
 * runtime that never offers "Always Allow" (OpenCode answers "once" and ships
 * `hasSuggestions: false`) omits it, and so does a card recorded before this
 * field existed. A card with no scope reads exactly as it did before.
 */
export const AlwaysAllowScopeSchema = z
  .enum(['session', 'project', 'user'])
  .openapi('AlwaysAllowScope');

export type AlwaysAllowScope = z.infer<typeof AlwaysAllowScopeSchema>;

/** Whether a program's key started the work a card asks about, so each answer covers one call. */
export const StartedByProgramSchema = z
  .boolean()
  .optional()
  .describe("True when a program's key started this work, so each answer covers one call.");

export const ApprovalEventSchema = z
  .object({
    toolCallId: z.string(),
    toolName: z.string(),
    input: z.string(),
    inputComplete: z
      .boolean()
      .optional()
      .describe("True when the runtime received the call's arguments."),
    requestCode: z
      .string()
      .optional()
      .describe('Server-derived display code for the exact request'),
    timeoutMs: z.number().describe('Server-side approval timeout in milliseconds'),
    startedAt: z.number().describe('Server timestamp when the approval timer started'),
    // SDK-provided rich context for the approval UI
    title: z.string().optional().describe('Full permission prompt sentence from SDK'),
    displayName: z.string().optional().describe('Short noun phrase for the tool action'),
    description: z.string().optional().describe('Human-readable subtitle from SDK'),
    blockedPath: z.string().optional().describe('File path that triggered the permission request'),
    decisionReason: z.string().optional().describe('Why this permission request was triggered'),
    hasSuggestions: z.boolean().describe('Whether "Always Allow" permission updates are available'),
    alwaysAllowScope: AlwaysAllowScopeSchema.optional().describe(
      'How far an accepted "Always Allow" reaches — named on the card so the click is informed'
    ),
    alwaysAllowBreadth: AlwaysAllowBreadthSchema.optional().describe(
      'Whether "Always Allow" on an MCP tool covers that tool or every tool from its server'
    ),
    alwaysAllowAdds: z
      .array(z.string())
      .optional()
      .describe('What Always allow adds, one entry per change.'),
    startedByProgram: StartedByProgramSchema,
    remainingMs: z
      .number()
      .optional()
      .describe(
        'Server-authoritative ms left before auto-deny; present on recovery re-emit so the countdown resumes without resetting'
      ),
  })
  .openapi('ApprovalEvent');

export type ApprovalEvent = z.infer<typeof ApprovalEventSchema>;

export const QuestionPromptEventSchema = z
  .object({
    toolCallId: z.string(),
    questions: z.array(QuestionItemSchema),
    startedAt: z
      .number()
      .optional()
      .describe('Server timestamp when the question timer started; present on recovery re-emit'),
    remainingMs: z
      .number()
      .optional()
      .describe(
        'Server-authoritative ms left before auto-deny; present on recovery re-emit so the countdown resumes without resetting'
      ),
  })
  .openapi('QuestionPromptEvent');

export type QuestionPromptEvent = z.infer<typeof QuestionPromptEventSchema>;

/**
 * Path A DTO describing a single pending interaction recoverable on session
 * (re)connect. Discriminated by `type`; every branch carries the
 * server-authoritative `startedAt`/`remainingMs` so the client can resume the
 * countdown without resetting it.
 */
export const PendingInteractionDTOSchema = z
  .discriminatedUnion('type', [
    z.object({
      type: z.literal('approval'),
      id: z.string(),
      startedAt: z.number(),
      remainingMs: z.number(),
      /**
       * The full budget the ask was given, from the runtime that will enforce
       * the auto-deny. `remainingMs` says how much is left; this says of what,
       * which is what the card's draining bar is drawn against. Optional so a
       * recovered interaction recorded before this field existed still replays.
       */
      timeoutMs: z.number().optional(),
      /**
       * True once nobody answered inside the budget and the agent is simply
       * waiting (spec `ask-parks-on-timeout`). Stamped by
       * `listPendingInteractions`, never stored and never broadcast as its own
       * event: it is a function of `startedAt` and the budget, and a second copy
       * would be a second answer free to disagree.
       *
       * A parked interaction ships NO `timeoutMs`, so a card draws no bar for
       * it. `remainingMs` still counts down to the park ceiling, which is what
       * the server reads; it is not what the person is shown.
       */
      parked: z.boolean().optional(),
      toolName: z.string(),
      input: z.string(),
      inputComplete: z
        .boolean()
        .optional()
        .describe("True when the runtime received the call's arguments."),
      requestCode: z
        .string()
        .optional()
        .describe('Server-derived display code for the exact request'),
      title: z.string().optional(),
      displayName: z.string().optional(),
      description: z.string().optional(),
      blockedPath: z.string().optional(),
      decisionReason: z.string().optional(),
      hasSuggestions: z.boolean(),
      /** See {@link AlwaysAllowScopeSchema} — carried so a recovered card names its scope too. */
      alwaysAllowScope: AlwaysAllowScopeSchema.optional(),
      /** See {@link AlwaysAllowBreadthSchema} — so a recovered card still asks which. */
      alwaysAllowBreadth: AlwaysAllowBreadthSchema.optional(),
      alwaysAllowAdds: z
        .array(z.string())
        .optional()
        .describe('What Always allow adds, one entry per change.'),
      startedByProgram: StartedByProgramSchema,
    }),
    z.object({
      type: z.literal('question'),
      id: z.string(),
      startedAt: z.number(),
      remainingMs: z.number(),
      /**
       * The full budget this ask was given — the same field the approval member
       * carries, and stamped by the same selector, so a card can anchor its
       * countdown to `startedAt + timeoutMs` whatever kind it is drawing.
       *
       * Without it a client can only work from `remainingMs`, which is the
       * budget MINUS the time already spent — so a question listed six minutes
       * in reads as four minutes of budget and is born nearly expired
       * (DOR-1330). Optional because a replay recorded before this field
       * existed must still parse.
       */
      timeoutMs: z.number().optional(),
      /** True once nobody answered in time and the agent is waiting; see the approval member above. */
      parked: z.boolean().optional(),
      questions: z.array(QuestionItemSchema),
    }),
    z.object({
      type: z.literal('elicitation'),
      id: z.string(),
      startedAt: z.number(),
      remainingMs: z.number(),
      /** The full budget this ask was given; see the question member above. */
      timeoutMs: z.number().optional(),
      /** True once nobody answered in time and the agent is waiting; see the approval member above. */
      parked: z.boolean().optional(),
      serverName: z.string(),
      message: z.string(),
      mode: ElicitationModeSchema.optional(),
      url: z.string().optional(),
      elicitationId: z.string().optional(),
      requestedSchema: z.record(z.string(), z.unknown()).optional(),
    }),
  ])
  .openapi('PendingInteractionDTO');

export type PendingInteractionDTO = z.infer<typeof PendingInteractionDTOSchema>;

export const ApiRetryEventSchema = z
  .object({
    attempt: z.number(),
    maxRetries: z.number(),
    retryDelayMs: z.number(),
    errorStatus: z.number().nullable(),
  })
  .openapi('ApiRetryEvent');

export type ApiRetryEvent = z.infer<typeof ApiRetryEventSchema>;

export const DoneEventSchema = z
  .object({
    sessionId: z.string(),
    messageIds: z.object({ user: z.string(), assistant: z.string() }).optional(),
  })
  .openapi('DoneEvent');

export type DoneEvent = z.infer<typeof DoneEventSchema>;

/**
 * Why the SDK query loop terminated. Mirrors the SDK's `TerminalReason` union
 * (introduced in 0.2.91); the trailing `string & {}` alternative keeps
 * forward-compatibility if future SDK versions add values without breaking
 * downstream pattern matching.
 */
export const TerminalReasonSchema = z
  .union([
    z.enum([
      'completed',
      'aborted_tools',
      'aborted_streaming',
      'max_turns',
      'blocking_limit',
      'rapid_refill_breaker',
      'prompt_too_long',
      'image_error',
      'model_error',
      'stop_hook_prevented',
      'hook_stopped',
      'tool_deferred',
    ]),
    z.string(),
  ])
  .openapi('TerminalReason');

export type TerminalReason = z.infer<typeof TerminalReasonSchema>;

/**
 * How a turn ends when a Stop landed before the agent got its words: nothing
 * was sent, so only DorkOS's own record of the turn holds them.
 */
export const STOPPED_BEFORE_START = 'stopped_before_start';

/**
 * The terminal reasons that mean a turn was CUT SHORT rather than finishing or
 * failing — the SDK's two abort reasons, plus the `interrupted` DorkOS supplies
 * itself when a stop killed the process before the SDK could name one, and
 * {@link STOPPED_BEFORE_START}.
 *
 * **One source, because two readings of one turn may not disagree.** The
 * session projector settles these as the `interrupted` lifecycle, and the
 * claude-code result mapper uses them to decide whether a non-success `result`
 * is a failure or a stop. Those two lived as byte-identical hand-kept copies in
 * different service domains until DOR-1320's review; a set that drifts would
 * mean a turn shown as stopped whose error frame says it crashed.
 *
 * **Shape, never intent.** These say a turn was aborted, NOT who aborted it.
 * The CLI collapses nine distinct abort causes — an operator interrupt, a
 * shutdown, an API refusal fallback, an unlabelled internal teardown — into
 * these same two strings, and the distinction never reaches the SDK surface. So
 * a caller that needs "a PERSON stopped this" must AND this with a record of
 * having asked (`claude-code/agent-types.ts`, `stoppedQueries`), which rides the
 * wire as {@link SessionStatusEventSchema}'s `stopWasRequested` and reaches
 * settlement through `turn_end`. `isUnrequestedAbortFailure` in `run-outcome` is
 * the one place that ANDs the two.
 */
export const INTERRUPTED_TERMINAL_REASONS: ReadonlySet<string> = new Set([
  'interrupted',
  'stopped_before_start',
  'aborted_streaming',
  'aborted_tools',
]);

/**
 * Whether a terminal reason says the turn was cut short rather than finishing
 * or failing.
 *
 * Read defensively rather than by narrowing: {@link TerminalReasonSchema} is a
 * forward-open union, so an unfamiliar value is simply not an abort. See
 * {@link INTERRUPTED_TERMINAL_REASONS} for why this answers shape and never
 * intent.
 *
 * @param terminalReason - The reason a turn ended, if it carried one
 */
export function isInterruptedTerminalReason(terminalReason: string | undefined): boolean {
  return terminalReason !== undefined && INTERRUPTED_TERMINAL_REASONS.has(terminalReason);
}

// === Runtime-neutral Usage / Cost Status ===

/** Utilization health for a subscription window (drives amber/red styling). */
export const UsageStateSchema = z.enum(['ok', 'warning', 'exhausted']).openapi('UsageState');

/** Inferred type for {@link UsageStateSchema}. */
export type UsageState = z.infer<typeof UsageStateSchema>;

/**
 * Runtime-neutral usage/cost descriptor for the status strip. Each runtime
 * populates the fields it can honestly report; a runtime with no meaningful
 * quota or cost omits `usage` entirely and the item hides (ADR: runtime
 * usage/cost as a session-status field). Carried on the `session_status`
 * projection, not through a synchronous runtime method.
 */
export const UsageStatusSchema = z
  .object({
    /**
     * How this session's usage should be read:
     * - `subscription`: a metered plan with a utilization window (Claude Max/Pro).
     * - `pay-as-you-go`: per-token billing with cost-to-date, no quota (OpenCode).
     */
    kind: z.enum(['subscription', 'pay-as-you-go']),
    /** Fraction 0..1 of the active subscription window consumed. Subscription only. */
    utilization: z.number().min(0).optional(),
    /** Human label for the active window/plan, e.g. "5-hour window", "7-day Opus". */
    windowLabel: z.string().optional(),
    /** ISO timestamp when the current window resets. Subscription only. */
    resetsAt: z.string().optional(),
    /**
     * Cumulative USD cost for the relevant scope: session cost for
     * `pay-as-you-go` (primary) and an optional secondary figure for
     * `subscription`.
     */
    costUsd: z.number().min(0).optional(),
    /**
     * Which price table `costUsd` was computed from, when the runtime says:
     *
     * - `list` — the runtime's own published prices. The figure is as good as a
     *   cost figure gets, and a client shows it plain.
     * - `managed` — rates or a multiplier the operator's organization
     *   configured. Real, but not the public price, so a client that renders
     *   the number should say the rate is not the list one.
     * - `unknown` — no price row matched the model at all and the runtime
     *   priced it at some default's rate. This is a GUESS, and a client that
     *   renders it without saying so is claiming precision nobody has.
     *
     * Absent means the runtime reports no basis (every runtime but claude-code
     * today, and claude-code before it has priced its first request of a
     * session). Absent is read as `list`, which is what the SDK's own field doc
     * instructs and what every DorkOS cost figure meant before this field
     * existed.
     */
    costBasis: z.enum(['list', 'managed', 'unknown']).optional(),
    /** Utilization health. Absent implies `ok`. Subscription only. */
    state: UsageStateSchema.optional(),
    /** One-line tooltip detail (e.g. "Using overage capacity", active provider). */
    detail: z.string().optional(),
  })
  .openapi('UsageStatus');

/** Inferred type for {@link UsageStatusSchema}. */
export type UsageStatus = z.infer<typeof UsageStatusSchema>;

export const SessionStatusEventSchema = z
  .object({
    sessionId: z.string(),
    model: z.string().optional(),
    costUsd: z.number().optional(),
    contextTokens: z.number().int().optional(),
    contextMaxTokens: z.number().int().optional(),
    outputTokens: z.number().int().optional(),
    /**
     * Turn-total input tokens for the whole turn (summed across every API
     * round-trip), emitted ONLY on the terminal result status. Distinct from
     * `contextTokens` (the current-window size) and from the streaming
     * `outputTokens` delta the projector merges. Consumed by the AI-observability
     * seam (`gen_ai.usage.input_tokens` span attr + `$ai_input_tokens` bridge);
     * the status-strip projector ignores it. See ADR 260713-143958 Phase 7.
     */
    turnInputTokens: z.number().int().optional(),
    /**
     * Turn-total output tokens for the whole turn (summed across every API
     * round-trip), emitted ONLY on the terminal result status. Sibling of
     * {@link SessionStatusEventSchema}'s `turnInputTokens`; feeds
     * `gen_ai.usage.output_tokens` + `$ai_output_tokens`. Kept separate from the
     * streaming `outputTokens` delta so the projector's merge is unaffected.
     */
    turnOutputTokens: z.number().int().optional(),
    /**
     * Turn-total thinking tokens, already counted inside
     * {@link SessionStatusEventSchema}'s `turnOutputTokens` — a share of the
     * output, never an addition to it. Summed across models on the terminal
     * result status, like its two siblings.
     *
     * **Absent is not zero, and the difference matters.** A runtime reports this
     * only for turns it actually recorded it on; a session resumed from an older
     * transcript reports a PARTIAL count for the turns that predate the field.
     * So a reader may say "the model spent this many tokens thinking" and may
     * not say "the model did not think" — which is why nothing is written here
     * unless a model reported the field, rather than a zero standing in for
     * silence.
     */
    turnThinkingTokens: z.number().int().optional(),
    /**
     * This turn's own cost in USD, emitted ONLY on the terminal result status —
     * the share of `costUsd` (the session's running cost) that this one turn
     * added. Sibling of {@link SessionStatusEventSchema}'s `turnInputTokens`;
     * feeds `gen_ai.usage.cost` + the `$ai_generation` cost, which describe one
     * turn and so must never read the running figure. Absent when the runtime
     * could not tell this turn's share apart. The observability seam then falls
     * back to `costUsd` ONLY for a runtime whose `costUsd` is already per-turn;
     * for a runtime whose `costUsd` is the running total (one that declares
     * `RuntimeCapabilities.costUsdIsRunningTotal`) it reports no cost at all.
     */
    turnCostUsd: z.number().min(0).optional(),
    /**
     * Turn-total prompt-cache reads, on the terminal result status only, summed
     * like `turnInputTokens`; unlike `cacheReadTokens`, which is one request's
     * window. Feeds the local turn usage ledger (DOR-5015).
     */
    turnCacheReadTokens: z.number().int().min(0).optional(),
    /** Turn-total prompt-cache writes; sibling of `turnCacheReadTokens`. */
    turnCacheCreationTokens: z.number().int().min(0).optional(),
    /** Tokens read from prompt cache (90% cost savings). */
    cacheReadTokens: z.number().int().optional(),
    /** Tokens written to prompt cache (slight write premium). */
    cacheCreationTokens: z.number().int().optional(),
    /** Why the query loop terminated (SDK 0.2.91+ `result.terminal_reason`). */
    terminalReason: TerminalReasonSchema.optional(),
    /**
     * Whether DorkOS ASKED this turn to stop — the INTENT half of a settlement
     * that `terminalReason` can only ever answer as shape.
     *
     * {@link INTERRUPTED_TERMINAL_REASONS} says a turn was aborted and never by
     * whom, so the two turns a person cares most about telling apart — "I
     * pressed Stop" and "it broke and gave up" — arrive wearing the same string.
     * A runtime that keeps its own record of having asked puts it here, beside
     * the reason it belongs to, and settlement reads the pair.
     *
     * **Carried beside a reason, not on every status.** A runtime attaches it
     * only when the reason it accompanies is one of the abort reasons, because
     * that is the only place it decides anything; on every other terminal the
     * field would be a fact no reader consults, written into the durable event
     * log of every turn forever.
     *
     * **Absent means unknown, and unknown settles as a stop.** A runtime with no
     * stop record of its own (codex, opencode) and every transcript written
     * before this field existed simply omit it, and settlement then behaves
     * exactly as it did before — an abort is a stop. Only a positive `false`,
     * paired with a fatal error frame, moves a turn to `error`.
     */
    stopWasRequested: z.boolean().optional(),
    /**
     * Runtime-neutral usage/cost descriptor. Folded onto the durable
     * `status_change` projection so the merged Usage & cost status item can
     * render subscription utilization or pay-as-you-go cost. Absent when the
     * runtime has nothing meaningful to report.
     */
    usage: UsageStatusSchema.optional(),
    /**
     * A hard usage limit the session's account reported, or `null` to clear
     * one. Absent when this status says nothing about limits.
     */
    limit: SessionLimitSchema.nullable().optional(),
  })
  .openapi('SessionStatusEvent');

export type SessionStatusEvent = z.infer<typeof SessionStatusEventSchema>;

// === Context Usage Types ===

export const ContextUsageCategorySchema = z.object({
  name: z.string(),
  tokens: z.number().int(),
  color: z.string(),
});

export type ContextUsageCategory = z.infer<typeof ContextUsageCategorySchema>;

export const ContextUsageSchema = z
  .object({
    totalTokens: z.number().int(),
    maxTokens: z.number().int(),
    percentage: z.number(),
    model: z.string(),
    categories: z.array(ContextUsageCategorySchema),
  })
  .openapi('ContextUsage');

export type ContextUsage = z.infer<typeof ContextUsageSchema>;

export const TaskItemSchema = z
  .object({
    id: z.string(),
    subject: z.string(),
    description: z.string().optional(),
    activeForm: z.string().optional(),
    status: SessionTaskStatusSchema,
    blockedBy: z.array(z.string()).optional(),
    blocks: z.array(z.string()).optional(),
    owner: z.string().optional(),
  })
  .openapi('TaskItem');

export type TaskItem = z.infer<typeof TaskItemSchema>;

export const TaskUpdateEventSchema = z
  .object({
    action: z.enum(['create', 'update', 'snapshot', 'id_assigned', 'remove']),
    task: TaskItemSchema,
    tasks: z.array(TaskItemSchema).optional(),
    /**
     * For `id_assigned`: the provisional key (`pending:<toolUseId>`) being
     * replaced by `task.id`, the SDK's confirmed real id. Unused by every
     * other action.
     */
    previousId: z.string().optional(),
  })
  .openapi('TaskUpdateEvent');

export type TaskUpdateEvent = z.infer<typeof TaskUpdateEventSchema>;

export const RelayReceiptEventSchema = z
  .object({
    messageId: z.string(),
    traceId: z.string(),
  })
  .openapi('RelayReceiptEvent');

export type RelayReceiptEvent = z.infer<typeof RelayReceiptEventSchema>;

export const MessageDeliveredEventSchema = z
  .object({
    messageId: z.string(),
    subject: z.string(),
    status: z.enum(['delivered', 'failed']),
  })
  .openapi('MessageDeliveredEvent');

export type MessageDeliveredEvent = z.infer<typeof MessageDeliveredEventSchema>;

export const RelayMessageEventSchema = z
  .object({
    messageId: z.string(),
    payload: z.unknown(),
    subject: z.string().optional(),
    from: z.string().optional(),
  })
  .openapi('RelayMessageEvent');

export type RelayMessageEvent = z.infer<typeof RelayMessageEventSchema>;

// === Background Task Type/Status (needed by both events and parts) ===

/**
 * What kind of background work a task is: a helper `agent`, a background shell
 * (`bash`), or `other` for every task type DorkOS does not draw on its own — a
 * Monitor, a Workflow, a backgrounded MCP task, or a type a newer runtime adds
 * (spec `warm-process-lifecycle` D8). An `other` task shows its own label and
 * can be stopped like any other.
 */
export const BackgroundTaskTypeSchema = z
  .enum(['agent', 'bash', 'other'])
  .openapi('BackgroundTaskType');
export type BackgroundTaskType = z.infer<typeof BackgroundTaskTypeSchema>;

/**
 * How a background child ended, or that it has not.
 *
 * Four of the five are what the RUNTIME reported: still `running`, finished
 * `complete`, failed with an `error`, or `stopped` because something stopped it.
 *
 * `untracked` is the fifth and the only one DorkOS says on its own behalf, and
 * it means something weaker than all of them: **DorkOS can no longer see this
 * child, and does not know whether it is still running** (DOR-1108). It is what
 * the agent's process ending leaves behind — a subagent inside that process is
 * indeed gone, but a child the agent DETACHED (a dev server it started in the
 * background, say) carries on perfectly well, and from the outside the two look
 * identical. Reporting either as `stopped` would state a fact nobody checked.
 *
 * Consumers treat it like any other terminal status — it leaves the running
 * count, it retires the row — but must never word it as "stopped" or draw it as
 * a failure. Nothing failed; DorkOS simply lost sight of it.
 */
export const BackgroundTaskStatusSchema = z
  .enum(['running', 'complete', 'error', 'stopped', 'untracked'])
  .openapi('BackgroundTaskStatus');
export type BackgroundTaskStatus = z.infer<typeof BackgroundTaskStatusSchema>;

// === Background Task Lifecycle Events ===

export const BackgroundTaskStartedEventSchema = z
  .object({
    taskId: z.string(),
    taskType: BackgroundTaskTypeSchema,
    startedAt: z.number(),
    /**
     * On Claude Code, the chat that STARTED the task (the parent's own session
     * id), not a session of the helper's: the name is historical. A helper is
     * named by `taskId`, which equals the `agent_id` Claude Code's hooks give its
     * tool calls (spec `computer-side-starts-alone` §5.1, C11-3).
     */
    subagentSessionId: z.string().optional(),
    toolUseId: z.string().optional(),
    description: z.string().optional(),
    command: z.string().optional(),
    /**
     * The runtime's own name for the task's type, when it reports one (Claude
     * Code's `task_type`: `local_agent`, `local_bash`, a Monitor's, a
     * Workflow's). Kept beside {@link BackgroundTaskTypeSchema}'s coarse answer
     * so an `other` task still says what it is. Absent when the runtime names
     * none.
     */
    runtimeTaskType: z.string().optional(),
    /**
     * Housekeeping work the runtime asked hosts to keep out of activity
     * indicators — a watcher it started to stay oriented, not work anybody
     * requested. **Absent means not housekeeping**, which is also what every
     * runtime that does not report this says: only claude-code sets it today
     * (SDK 0.3.247+), so an OpenCode or Codex task reads as ordinary work.
     */
    ambient: z.boolean().optional(),
  })
  .openapi('BackgroundTaskStartedEvent');

export type BackgroundTaskStartedEvent = z.infer<typeof BackgroundTaskStartedEventSchema>;

export const BackgroundTaskProgressEventSchema = z
  .object({
    taskId: z.string(),
    toolUses: z.number().int().optional(),
    lastToolName: z.string().optional(),
    durationMs: z.number().int(),
    summary: z.string().optional(),
  })
  .openapi('BackgroundTaskProgressEvent');

export type BackgroundTaskProgressEvent = z.infer<typeof BackgroundTaskProgressEventSchema>;

export const BackgroundTaskDoneEventSchema = z
  .object({
    taskId: z.string(),
    status: z.enum(['completed', 'failed', 'stopped']),
    summary: z.string().optional(),
    toolUses: z.number().int().optional(),
    durationMs: z.number().int().optional(),
    /**
     * Housekeeping work the runtime asked hosts to keep out of activity
     * indicators. Repeated on the terminal event, not only on the start, so a
     * client that joined mid-turn and never saw the start still knows not to
     * mark this one finished. Absent means not housekeeping; only claude-code
     * sets it today.
     */
    ambient: z.boolean().optional(),
  })
  .openapi('BackgroundTaskDoneEvent');

export type BackgroundTaskDoneEvent = z.infer<typeof BackgroundTaskDoneEventSchema>;

/**
 * A forwarded text delta from a subagent's stream, emitted when the SDK
 * `forwardSubagentText` option is enabled (SDK 0.2.119+). `parentToolUseId`
 * correlates the delta to the originating background task — it matches the
 * `toolUseId` carried on the corresponding `background_task_started` event.
 */
export const SubagentTextDeltaEventSchema = z
  .object({
    parentToolUseId: z.string(),
    text: z.string(),
  })
  .openapi('SubagentTextDeltaEvent');

export type SubagentTextDeltaEvent = z.infer<typeof SubagentTextDeltaEventSchema>;

export const SystemStatusEventSchema = z
  .object({
    message: z.string(),
    /**
     * Raw SDK status value (SDK 0.2.108+, e.g. `'requesting'`), a generic status
     * channel; `message` is the fallback for renderers that ignore it. Compaction
     * rides {@link OperationProgressEventSchema}, not this.
     */
    status: z.string().optional(),
    /** The limit that holds a wait, which a person can raise: `machine_full` (agent chats) or `claude_agents_full`. Open-ended. */
    reason: z.string().optional(),
  })
  .openapi('SystemStatusEvent');

export type SystemStatusEvent = z.infer<typeof SystemStatusEventSchema>;

/**
 * The `status` a turn carries while it waits for a free agent slot on this
 * computer (DOR-3012). Unlike the SDK's own tokens it is shown: the chat's
 * status strip reads its `message`, and a room says the agent is waiting.
 */
export const SLOT_WAIT_STATUS = 'waiting_for_slot';

/**
 * The words that status carries, fixed by the server. A scheduled run pauses
 * its time limit only for this exact status and text, and its run row shows
 * this text while it waits, never words read off the stream (DOR-4576).
 */
export const SLOT_WAIT_TEXT = 'Waiting to start: every agent on this computer is busy.';

/**
 * The `status` a turn carries while one of its heavy shell jobs (a build, a
 * test suite, an install) waits for the computer to calm down (DOR-4209). Shown
 * like {@link SLOT_WAIT_STATUS}: the chat's status strip reads its `message`,
 * which gives the job's place in line and nothing about the jobs ahead. Sent
 * again every minute while the job waits. It never pauses a run's time limit
 * (`isWaitingToStart` in `run-time-limit.ts` reads the slot wait alone): the
 * turn has started.
 */
export const LOAD_WAIT_STATUS = 'waiting_for_load';

/**
 * The named long-running operations a runtime can report progress for. An
 * extensible union: today only `compaction` (context-window summarization), but
 * a runtime that exposes indexing, cloning, or model-download progress adds its
 * kind here and every consumer keeps working (unknown kinds degrade to the
 * generic bar treatment). Runtime-agnostic by construction.
 */
export const OperationKindSchema = z.enum(['compaction']).openapi('OperationKind');

export type OperationKind = z.infer<typeof OperationKindSchema>;

/** Lifecycle phase of an operation: it begins, then resolves to done or failed. */
export const OperationStateSchema = z.enum(['started', 'done', 'failed']).openapi('OperationState');

export type OperationState = z.infer<typeof OperationStateSchema>;

/**
 * Base object shape for {@link OperationProgressEventSchema}, WITHOUT the
 * cross-field refinement. Exists only so the durable-stream `SessionEvent`
 * member can reuse the fields via `.shape` — a `discriminatedUnion` member must
 * be a plain object, and `.superRefine()` returns a `ZodEffects` with no
 * `.shape`. Validate through {@link OperationProgressEventSchema}, never this.
 *
 * @internal Reused by `session-stream.ts`; not the authoritative contract.
 */
export const OperationProgressEventShapeSchema = z.object({
  /** Which operation this progress is for (extensible union). */
  operation: OperationKindSchema,
  /** Lifecycle phase: `started` opens the treatment, `done`/`failed` resolve it. */
  state: OperationStateSchema,
  /**
   * Whether `percent` is meaningful. `false` → render an indeterminate bar
   * (the runtime cannot report completion fraction — e.g. SDK compaction
   * exposes none, so parity with the CLI's own indeterminate bar is honest).
   */
  determinate: z.boolean(),
  /** Completion fraction 0–100, present iff `determinate` is true. */
  percent: z.number().min(0).max(100).optional(),
  /** Optional human-readable operation label (e.g. "Compacting context…"). */
  message: z.string().optional(),
  /** Human-readable failure reason; present only when `state` is `failed`. */
  error: z.string().optional(),
  /**
   * For a compaction: set when the agent asked for it (DOR-2732), so a FAILED
   * one still says who asked. Server-stamped, like the boundary's own tag.
   */
  requestedBy: z.enum(['agent']).optional(),
});

/**
 * Runtime-agnostic progress for a named long-running operation (DOR-110). The
 * single structured contract that replaces per-runtime, stringly-typed progress
 * signals (the old `system_status` `compactResult`/`compacting` fields the
 * client string-matched). Every runtime maps its native progress onto this
 * shape; a runtime that cannot observe a start simply omits the `started`
 * event (honest degradation), and the client renders whatever phases arrive.
 *
 * Phase semantics: a `started` shows the progress treatment (an indeterminate
 * bar when `determinate` is false, a `percent` bar when true); a `done` or
 * `failed` resolves it. On `failed`, `error` carries the human-readable reason.
 * `message` is optional operation-labelling copy (e.g. "Compacting context…")
 * the producer supplies, so the client never has to synthesize or string-match
 * copy from a status token.
 *
 * The field invariants are ENFORCED, not merely documented — this schema is the
 * authoritative contract future runtimes are onboarded against, so an adapter
 * that violates them fails wire validation rather than relying on defensive
 * consumers:
 * - `percent` is present iff `determinate` is true (a determinate phase must
 *   carry a fraction; an indeterminate one must not claim one), and
 * - `error` is present only when `state` is `failed`.
 */
export const OperationProgressEventSchema = OperationProgressEventShapeSchema.superRefine(
  (value, ctx) => {
    if (value.determinate && value.percent === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['percent'],
        message: 'percent is required when determinate is true',
      });
    }
    if (!value.determinate && value.percent !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['percent'],
        message: 'percent must be omitted when determinate is false',
      });
    }
    if (value.error !== undefined && value.state !== 'failed') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['error'],
        message: "error is only allowed when state is 'failed'",
      });
    }
  }
).openapi('OperationProgressEvent');

export type OperationProgressEvent = z.infer<typeof OperationProgressEventSchema>;

/**
 * A single memory entry surfaced by the SDK — either a recalled file (with a real
 * path) or a synthesized summary (with a `<synthesis:DIR>` sentinel path and `content`).
 * Shared by the wire event (`MemoryRecallEventSchema`) and the rendered part
 * (`MemoryRecallPartSchema`).
 */
export const MemoryEntrySchema = z.object({
  /** Absolute path to the memory file, or `<synthesis:DIR>` sentinel when mode is 'synthesize'. */
  path: z.string(),
  scope: z.enum(['personal', 'team']),
  /** Synthesis paragraph. Only present when mode is 'synthesize'. */
  content: z.string().optional(),
});

export type MemoryEntry = z.infer<typeof MemoryEntrySchema>;

/**
 * Emitted when the SDK's memory recall supervisor surfaces memories into the turn
 * (SDK 0.2.105+). Mirrors `SDKMemoryRecallMessage`.
 */
export const MemoryRecallEventSchema = z
  .object({
    mode: z.enum(['select', 'synthesize']),
    memories: z.array(MemoryEntrySchema),
  })
  .openapi('MemoryRecallEvent');

export type MemoryRecallEvent = z.infer<typeof MemoryRecallEventSchema>;

/**
 * The fields that mark a compaction THE AGENT asked for (`compact_my_session`,
 * DOR-2732), shared by the wire event, the rendered part and the history
 * metadata so the three cannot drift.
 *
 * Server-derived, never read off model text: the dispatcher stamps them on the
 * boundary of the compaction it ran because the agent asked. Absent on every
 * other compaction, which renders exactly as it always has.
 */
const agentCompactionShape = {
  /** Who asked for this compaction, when it was not the person or the runtime. */
  requestedBy: z.enum(['agent']).optional(),
  /** Share of the context window in use when the agent asked, 0–100. */
  contextPercent: z.number().int().min(0).max(100).optional(),
  /**
   * When the agent asked (ISO-8601). What places the summary in a reopened
   * conversation whose own compaction rows carry no time: only a compaction
   * after this moment can be the one the agent asked for.
   */
  requestedAt: z.string().optional(),
};

/**
 * Emitted at a context-window compaction boundary (SDK `compact_boundary`).
 * Carries the SDK's `compact_metadata` so a renderer can show "Compacted — N
 * tokens summarized (manual/auto)". All fields are optional: the mapper forwards
 * only what the SDK supplies, and a malformed boundary still validates as `{}`
 * (the prior shape). `trigger` and `preTokens` are present in normal operation.
 */
export const CompactBoundaryEventSchema = z
  .object({
    ...TimingFields,
    /** What triggered compaction: `'manual'` (user ran /compact) or `'auto'` (context-pressure threshold). */
    trigger: z.enum(['manual', 'auto']).optional(),
    /** Context tokens occupying the window immediately before compaction. */
    preTokens: z.number().int().optional(),
    /** Context tokens remaining after the summary replaced the history. */
    postTokens: z.number().int().optional(),
    /** Wall-clock duration of the compaction, in milliseconds. */
    durationMs: z.number().int().optional(),
    ...agentCompactionShape,
  })
  .openapi('CompactBoundaryEvent');

export type CompactBoundaryEvent = z.infer<typeof CompactBoundaryEventSchema>;

/**
 * The fields that identify ONE stored image, shared by the wire event
 * ({@link SessionImageEventSchema}) and the rendered part
 * ({@link ImagePartSchema}) — the same one-shape-two-users arrangement
 * {@link MemoryEntrySchema} has.
 *
 * **There is no `data` field here, and there must never be one.** An image is
 * addressed by `url`, and the bytes stay behind that URL. Inlining them as
 * base64 would work on the first render and fail everywhere afterwards: a
 * session's event stream is replayed in full on every reconnect and every
 * `Last-Event-ID` catch-up, so a single 2 MB picture becomes ~2.7 MB of base64
 * re-sent on every refresh. The replay buffers hold a bounded WINDOW of a
 * session (`RING_BUFFER_MAX_EVENTS`/`RING_BUFFER_MAX_BYTES`,
 * `EVENT_LOG_MAX_EVENTS`/`EVENT_LOG_MAX_BYTES`), so inlined images do not grow
 * memory without limit — they do something subtler and worse, which is spend
 * the window. Two pictures can evict the words of the turn that produced them.
 * The reference is a few hundred bytes, and the browser fetches the picture
 * itself once and caches it.
 */
const sessionImageShape = {
  /**
   * Opaque id of the stored bytes. Never a path: the store that minted it
   * refuses any id that could be read as one.
   */
  attachmentId: z.string().min(1),
  /**
   * Where to fetch the bytes — **whatever the attachment store answered**,
   * stored verbatim and never rebuilt from the ids. The same reasoning as the
   * room attachment row's `url` column: today's local store answers a
   * server-relative `/api/sessions/…` that a reader could in principle
   * reconstruct, and a bucket-backed one would answer an absolute `https://…`
   * that nothing could. Recomputing it would work right up until the bytes
   * moved, which is the day the seam exists for.
   */
  url: z.string().min(1),
  /** IANA media type the bytes were stored as, from a fixed allowlist. */
  mediaType: z.string().min(1),
  /** Byte length as stored, so a renderer can budget before it fetches. */
  size: z.number().int().nonnegative(),
  /** What the picture is, for a screen reader and for when the bytes are gone. */
  alt: z.string().optional(),
} as const;

/**
 * An image the turn produced, announced on the session stream.
 *
 * Emitted by a runtime adapter AFTER it has stored the bytes, so by the time a
 * client sees this the image is already fetchable.
 */
export const SessionImageEventSchema = z.object(sessionImageShape).openapi('SessionImageEvent');

/** Inferred type for {@link SessionImageEventSchema}. */
export type SessionImageEvent = z.infer<typeof SessionImageEventSchema>;

/**
 * The subagent-attribution field a denial carries, shared by the event and the
 * part it becomes so the two can never drift.
 *
 * **Not a DorkOS agent id.** Everything else in this file that says `agentId`
 * (e.g. {@link McpSigninPartSchema}) means the ULID of an agent DorkOS created
 * and can name. This one is the runtime's OWN handle for a child it spawned
 * inside a single turn — `agent_id` on `SDKPermissionDeniedMessage`, the same
 * value `canUseTool` receives as `agentID` — and DorkOS has no directory to
 * look it up in. It is carried because attribution without it is impossible:
 * a denial with no `agentId` happened on the main thread, and one with an
 * `agentId` happened inside a child the reader never saw start.
 */
const deniedAgentShape = {
  /** The runtime's id for the subagent whose tool call was denied; absent on the main thread. */
  agentId: z.string().optional(),
} as const;

/**
 * Emitted when the SDK denies a tool call before it reaches `canUseTool` — an
 * auto-mode safety classifier denial (`reasonType === 'classifier'`), or a
 * BACKGROUNDED subagent's call the CLI auto-denies because a detached child has
 * no one to ask (`reasonType === 'asyncAgent'`, DOR-795). Mirrors
 * `SDKPermissionDeniedMessage`. Rendered as a read-only denial chip.
 */
export const PermissionDeniedEventSchema = z
  .object({
    /** SDK tool-use id of the denied call. */
    toolCallId: z.string(),
    /** Name of the tool that was denied (e.g. `'Bash'`). */
    toolName: z.string(),
    /** Discriminator for why the call was denied (e.g. `'classifier'`, `'asyncAgent'`, `'rule'`). */
    reasonType: z.string().optional(),
    /** Human-readable reason from the deciding component, when available. */
    reason: z.string().optional(),
    /**
     * WHAT was being asked, on a refusal DorkOS wrote itself (DOR-2101).
     *
     * `no_approval_surface` is stamped on three different asks — a tool
     * wanting permission, an `AskUserQuestion`, and an MCP server's
     * elicitation — and only the first is a TOOL the run lost. A run that did
     * its work and then asked a question was otherwise indistinguishable from
     * one that could not lift a finger, and the `blocked` rule
     * (`@dorkos/shared/run-outcome`) would have recorded the first as the
     * second, under copy that says "tools".
     *
     * Written in the same statement as `reasonType`, by the one function that
     * writes either (`refuseWithNobodyToAsk`), so the pair always travels
     * together. Absent on every OTHER kind of denial, where it would mean
     * nothing.
     */
    askKind: z.enum(['tool', 'question', 'elicitation']).optional(),
    /** The rejection message returned to the model in the tool_result. */
    message: z.string(),
    ...deniedAgentShape,
  })
  .openapi('PermissionDeniedEvent');

export type PermissionDeniedEvent = z.infer<typeof PermissionDeniedEventSchema>;

/**
 * Emitted when a turn ran on another model than the one its session names,
 * because the account cannot use it (DOR-3168), or who pays does not serve it
 * (DOR-2636): a session on
 * DorkOS credits naming a model credits do not cover runs on the service's
 * suggestion instead. Never a silent switch, so it is recorded durably and
 * rendered as a lasting notice in the conversation, on every surface that ran
 * the turn (a chat, a schedule, a room).
 */
export const ModelSubstitutedEventSchema = z
  .object({
    /** The model id the session named. */
    from: z.string(),
    /** That model's display name, as the runtime names it. */
    fromName: z.string(),
    /** The model id the turn ran on. */
    to: z.string(),
    /** That model's display name, as the service names it. */
    toName: z.string(),
    /** Why: credits do not cover the model, or the signed-in account cannot use it. */
    reason: z.enum(['credits-not-covered', 'account-not-available']),
  })
  .openapi('ModelSubstitutedEvent');

/** Inferred type for {@link ModelSubstitutedEventSchema}. */
export type ModelSubstitutedEvent = z.infer<typeof ModelSubstitutedEventSchema>;

/**
 * How many of a project's own OpenCode add-ons DorkOS kept off (DOR-4404).
 *
 * The shared OpenCode sidecar loads no project's config or code (DOR-4394),
 * so a project's plugins, tools and MCP servers stay off. Counts only, from
 * DorkOS's own record of what it withheld: never a name or any other text the
 * project wrote.
 */
export const ProjectAddonsOffEventSchema = z
  .object({
    /** Plugin files and config `plugin` entries kept off. */
    plugins: z.number().int().nonnegative(),
    /** Custom tool files kept off. */
    tools: z.number().int().nonnegative(),
    /** MCP servers kept off. */
    mcpServers: z.number().int().nonnegative(),
  })
  .openapi('ProjectAddonsOffEvent');

/** Inferred type for {@link ProjectAddonsOffEventSchema}. */
export type ProjectAddonsOffEvent = z.infer<typeof ProjectAddonsOffEventSchema>;

/** How a background command left running by a Stop finally ended (DOR-3285). */
export const WorkLeftEndStatusSchema = z
  .enum(['completed', 'failed', 'stopped'])
  .openapi('WorkLeftEndStatus');

/** Inferred type for {@link WorkLeftEndStatusSchema}. */
export type WorkLeftEndStatus = z.infer<typeof WorkLeftEndStatusSchema>;

/** One background command a stopped turn could not end, by its task id. */
export const WorkLeftTaskSchema = z
  .object({
    /** The runtime's task id, which the per-task Stop takes. */
    taskId: z.string(),
    /** The shell command as the agent wrote it; empty when it is not known. */
    command: z.string(),
  })
  .openapi('WorkLeftTask');

/** Inferred type for {@link WorkLeftTaskSchema}. */
export type WorkLeftTask = z.infer<typeof WorkLeftTaskSchema>;

/**
 * Emitted when a Stop ended a turn but could not end every background command
 * that turn started (DOR-3285). It happens after the turn, so it is recorded
 * the moment it arrives and drawn as a lasting line under the stopped turn.
 */
export const WorkLeftRunningEventSchema = z
  .object({
    /** The commands still running, each with its own Stop. */
    tasks: z.array(WorkLeftTaskSchema),
  })
  .openapi('WorkLeftRunningEvent');

/** Inferred type for {@link WorkLeftRunningEventSchema}. */
export type WorkLeftRunningEvent = z.infer<typeof WorkLeftRunningEventSchema>;

/**
 * Emitted when a command a Stop left running later ends (DOR-3285), so the
 * line under the stopped turn can say it is over.
 */
export const WorkLeftEndedEventSchema = z
  .object({
    /** The task id named in the earlier `work_left_running`. */
    taskId: z.string(),
    /** How it ended. */
    status: WorkLeftEndStatusSchema,
  })
  .openapi('WorkLeftEndedEvent');

/** Inferred type for {@link WorkLeftEndedEventSchema}. */
export type WorkLeftEndedEvent = z.infer<typeof WorkLeftEndedEventSchema>;

export const PromptSuggestionEventSchema = z
  .object({
    suggestions: z.array(z.string()),
  })
  .openapi('PromptSuggestionEvent');

export type PromptSuggestionEvent = z.infer<typeof PromptSuggestionEventSchema>;

export const HookStartedEventSchema = z
  .object({
    hookId: z.string(),
    hookName: z.string(),
    hookEvent: z.string(),
    toolCallId: z.string().nullable(),
  })
  .openapi('HookStartedEvent');

export type HookStartedEvent = z.infer<typeof HookStartedEventSchema>;

export const HookProgressEventSchema = z
  .object({
    hookId: z.string(),
    stdout: z.string(),
    stderr: z.string(),
  })
  .openapi('HookProgressEvent');

export type HookProgressEvent = z.infer<typeof HookProgressEventSchema>;

export const HookResponseEventSchema = z
  .object({
    hookId: z.string(),
    hookName: z.string(),
    exitCode: z.number().optional(),
    outcome: z.enum(['success', 'error', 'cancelled']),
    stdout: z.string(),
    stderr: z.string(),
  })
  .openapi('HookResponseEvent');

export type HookResponseEvent = z.infer<typeof HookResponseEventSchema>;

// === Presence Types ===

/** Authoritative SDK session state change (idle/running/requires_action). */
export const SdkSessionStateSchema = z.enum(['idle', 'running', 'requires_action']);
export type SdkSessionState = z.infer<typeof SdkSessionStateSchema>;

export const SessionStateChangedEventSchema = z
  .object({
    state: SdkSessionStateSchema,
  })
  .openapi('SessionStateChangedEvent');

export type SessionStateChangedEvent = z.infer<typeof SessionStateChangedEventSchema>;

export const ElicitationPromptEventSchema = z
  .object({
    interactionId: z.string(),
    serverName: z.string(),
    message: z.string(),
    mode: ElicitationModeSchema.optional(),
    url: z.string().optional(),
    elicitationId: z.string().optional(),
    requestedSchema: z.record(z.string(), z.unknown()).optional(),
    timeoutMs: z.number().describe('Server-side elicitation timeout in milliseconds'),
    startedAt: z
      .number()
      .optional()
      .describe('Server timestamp when the elicitation timer started; present on recovery re-emit'),
    remainingMs: z
      .number()
      .optional()
      .describe(
        'Server-authoritative ms left before auto-deny; present on recovery re-emit so the countdown resumes without resetting'
      ),
  })
  .openapi('ElicitationPromptEvent');

export type ElicitationPromptEvent = z.infer<typeof ElicitationPromptEventSchema>;

export const ElicitationCompleteEventSchema = z
  .object({
    serverName: z.string(),
    elicitationId: z.string(),
  })
  .openapi('ElicitationCompleteEvent');

export type ElicitationCompleteEvent = z.infer<typeof ElicitationCompleteEventSchema>;

/**
 * A pending interaction (approval / question / elicitation) resolved without
 * riding the ordinary in-DorkOS answer path: the SDK aborted the gating tool
 * call (e.g. a mid-turn steered message superseded a pending AskUserQuestion),
 * the interaction timed out, or — an OpenCode permission specifically — its
 * `permission.replied` echo reported an answer given somewhere else (the
 * OpenCode TUI, another DorkOS client). Lets the projection drop the card
 * instead of leaving an answerable ghost, and — for `approved`/`denied` — earn
 * the same receipt an in-DorkOS answer would (DOR-1148).
 */
export const InteractionCancelledEventSchema = z
  .object({
    interactionId: z.string(),
    reason: z.enum(['aborted', 'timeout', 'approved', 'denied']).optional(),
  })
  .openapi('InteractionCancelledEvent');

export type InteractionCancelledEvent = z.infer<typeof InteractionCancelledEventSchema>;

/**
 * An agent-initiated destructive capability call is held in-session, awaiting the
 * operator's decision (DOR-939). Pushed onto the session event queue by the
 * in-session capability adapter; the projector tracks it as a pending hold so the
 * stall watchdog pauses, and the client renders the inline approval card.
 */
export const CapabilityApprovalRequiredEventSchema = z
  .object({
    /** The pending approval, rendered inline exactly as the dashboard card renders it. */
    approval: PendingApprovalSchema,
    /** Server epoch ms when the hold began — bounds the projector's pending-hold expiry. */
    startedAt: z.number(),
    /** How long the hold waits before it degrades to the poll payload (the hold cap). */
    capMs: z.number(),
  })
  .openapi('CapabilityApprovalRequiredEvent');

export type CapabilityApprovalRequiredEvent = z.infer<typeof CapabilityApprovalRequiredEventSchema>;

/**
 * An in-session capability approval hold ended (DOR-939) — retires the inline
 * card and drops the projector's pending hold.
 */
export const CapabilityApprovalResolvedEventSchema = z
  .object({
    /** The approval the hold was waiting on. */
    approvalId: z.string(),
    /** How it ended. */
    outcome: CapabilityApprovalOutcomeSchema,
  })
  .openapi('CapabilityApprovalResolvedEvent');

export type CapabilityApprovalResolvedEvent = z.infer<typeof CapabilityApprovalResolvedEventSchema>;

/**
 * The sign-in link a card renders, restricted to schemes a browser can be sent
 * to safely (DOR-1004).
 *
 * `https` for a real provider, plus `http` for loopback only — an OAuth provider
 * running on the same machine (a local MCP server, or the in-process mock the
 * tests drive) is reached over plain HTTP on `localhost`, and nothing leaves the
 * box. Everything else is refused at the schema: this URL is composed server-side
 * and rendered as a link a person is being told it is safe to click, so a
 * `javascript:` or `data:` value reaching a card is not a scenario worth being
 * one bug away from. Mirrors the posture `WidgetActionSchema` takes on `url`
 * actions.
 */
function isSafeSigninUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol === 'https:') return true;
  if (url.protocol !== 'http:') return false;
  return url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]';
}

/** The sign-in link a card renders; see {@link isSafeSigninUrl}. */
const SigninUrlSchema = z.string().refine(isSafeSigninUrl, {
  message: 'Sign-in links must be https, or http on loopback',
});

/**
 * How an in-conversation MCP sign-in ended (DOR-1004).
 *
 * Two words, because two are all a server can honestly observe: DorkOS itself
 * performs the token exchange, so it knows the sign-in landed (`connected`) or
 * that the provider refused it (`failed`). A person closing the browser tab and
 * never coming back leaves no server-side trace at all, so there is no third
 * word for it — the card simply stays until the conversation moves on.
 */
export const MCP_SIGNIN_OUTCOMES = ['connected', 'failed'] as const;

/** How an in-conversation MCP sign-in ended; see {@link MCP_SIGNIN_OUTCOMES}. */
export const McpSigninOutcomeSchema = z.enum(MCP_SIGNIN_OUTCOMES);

/** Inferred type for {@link McpSigninOutcomeSchema}. */
export type McpSigninOutcome = (typeof MCP_SIGNIN_OUTCOMES)[number];

/**
 * An agent asked a person to sign in to an OAuth-protected managed MCP server,
 * and the sign-in card belongs in the conversation (DOR-1004).
 *
 * Pushed by the in-session capability adapter when `mcp.signin` runs on a
 * surface that HAS a conversation to draw a card in. Unlike a capability
 * approval, the tool call does not wait for it: a browser OAuth round trip
 * routinely outlasts any safe hold, so the call returns, the turn ends, and the
 * card outlives its turn.
 */
export const McpSigninRequiredEventSchema = z
  .object({
    /** The managed server being signed in to (unique within the agent). */
    serverName: z.string(),
    /** ULID of the agent that owns the server. */
    agentId: z.string(),
    /** The sign-in flow this card drives; also what retires it. */
    flowId: z.string(),
    /** The sign-in link the card renders, opened only after the disclosure. */
    authorizeUrl: SigninUrlSchema,
    /** The custody disclosure, shown ABOVE the link — the consent order. */
    disclosure: z.string(),
  })
  .openapi('McpSigninRequiredEvent');

/** Inferred type for {@link McpSigninRequiredEventSchema}. */
export type McpSigninRequiredEvent = z.infer<typeof McpSigninRequiredEventSchema>;

/** An in-conversation MCP sign-in reached a terminal state (DOR-1004). */
export const McpSigninResolvedEventSchema = z
  .object({
    /** The sign-in flow that ended. */
    flowId: z.string(),
    /** How it ended. */
    outcome: McpSigninOutcomeSchema,
    /**
     * How many tools the server exposes, when the connect probe found out.
     *
     * The payoff line on the receipt ("Connected — 7 tools"), and optional
     * because not every path can answer it. Absent means "we don't know", never
     * zero.
     */
    toolCount: z.number().int().nonnegative().optional(),
  })
  .openapi('McpSigninResolvedEvent');

/** Inferred type for {@link McpSigninResolvedEventSchema}. */
export type McpSigninResolvedEvent = z.infer<typeof McpSigninResolvedEventSchema>;

export const StreamEventSchema = z
  .object({
    type: StreamEventTypeSchema,
    data: z.union([
      ModelRequestEventSchema,
      TextDeltaSchema,
      ThinkingDeltaSchema,
      ToolCallEventSchema,
      ToolProgressEventSchema,
      ApprovalEventSchema,
      QuestionPromptEventSchema,
      ErrorEventSchema,
      ApiRetryEventSchema,
      DoneEventSchema,
      SessionStatusEventSchema,
      TaskUpdateEventSchema,
      RelayReceiptEventSchema,
      MessageDeliveredEventSchema,
      RelayMessageEventSchema,
      BackgroundTaskStartedEventSchema,
      BackgroundTaskProgressEventSchema,
      BackgroundTaskDoneEventSchema,
      SubagentTextDeltaEventSchema,
      SystemStatusEventSchema,
      OperationProgressEventSchema,
      MemoryRecallEventSchema,
      CompactBoundaryEventSchema,
      PromptSuggestionEventSchema,
      HookStartedEventSchema,
      HookProgressEventSchema,
      HookResponseEventSchema,
      SessionStateChangedEventSchema,
      ContextUsageSchema,
      ElicitationPromptEventSchema,
      ElicitationCompleteEventSchema,
      PermissionDeniedEventSchema,
      ModelSubstitutedEventSchema,
      ProjectAddonsOffEventSchema,
      WorkLeftRunningEventSchema,
      WorkLeftEndedEventSchema,
      InteractionCancelledEventSchema,
      CapabilityApprovalRequiredEventSchema,
      CapabilityApprovalResolvedEventSchema,
      McpSigninRequiredEventSchema,
      McpSigninResolvedEventSchema,
      SessionImageEventSchema,
      z.strictObject({}), // opencode_helpers_off carries no native data
    ]),
  })
  .openapi('StreamEvent');

export type StreamEvent = z.infer<typeof StreamEventSchema>;

// === Message Part Types ===

export const TextPartSchema = z
  .object({
    type: z.literal('text'),
    text: z.string(),
  })
  .openapi('TextPart');

export type TextPart = z.infer<typeof TextPartSchema>;

export const HookStatusSchema = z.enum(['running', 'success', 'error', 'cancelled']);

export type HookStatus = z.infer<typeof HookStatusSchema>;

export const HookPartSchema = z.object({
  hookId: z.string(),
  hookName: z.string(),
  hookEvent: z.string(),
  status: HookStatusSchema,
  stdout: z.string(),
  stderr: z.string(),
  exitCode: z.number().optional(),
});

export type HookPart = z.infer<typeof HookPartSchema>;

/**
 * How a tool-approval request was answered, as the transcript records it.
 *
 * Distinct from `ApprovalOutcome` in `approval-schemas.ts`, which is about the
 * capability-approval primitive (`granted`/`consumed`/…). This one is about a
 * permission prompt inside a conversation: the person allowed it, denied it, or
 * never answered and the timer denied it for them.
 */
export const ToolApprovalOutcomeSchema = z.enum(['allowed', 'denied', 'expired']);

/** How a tool-approval request was answered. */
export type ToolApprovalOutcome = z.infer<typeof ToolApprovalOutcomeSchema>;

/**
 * How an `AskUserQuestion` ENDED — the question's counterpart to
 * {@link ToolApprovalOutcomeSchema}.
 *
 * A question is not an approval and must never borrow its words: "Expired —
 * denied" over a question nobody was asked to approve is the same class of lie
 * as a green "Question answered" over one nobody answered (DOR-1293). Four
 * members are the `interaction_resolved` resolutions a question can settle
 * with, spelled identically so the live fold and the reopened transcript agree.
 * Two are not resolutions at all:
 *
 * - `errored` — the ask itself failed. A runtime's own transcript can report
 *   this when DorkOS never saw the interaction (the raw CLI, a pruned log).
 * - `unresolved` — the transcript records the ask and NO ending, which is what
 *   a turn that died mid-question leaves behind. It is not a terminal state and
 *   nothing derives a receipt from it; it exists so "we do not know" is
 *   sayable, because the alternative was to keep saying "answered".
 */
export const QuestionOutcomeSchema = z.enum([
  'answered',
  'expired',
  'denied',
  'cancelled',
  'errored',
  'unresolved',
]);

/** How an `AskUserQuestion` ended. */
export type QuestionOutcome = z.infer<typeof QuestionOutcomeSchema>;

export const ToolCallPartSchema = z
  .object({
    type: z.literal('tool_call'),
    toolCallId: z.string(),
    toolName: z.string(),
    input: z.string().optional(),
    result: z.string().optional(),
    progressOutput: z.string().optional(),
    ...TimingFields,
    status: ToolCallStatusSchema,
    interactiveType: z.enum(['approval', 'question']).optional(),
    questions: z.array(QuestionItemSchema).optional(),
    answers: z.record(z.string(), z.string()).optional(),
    /**
     * How the question ENDED, when something can say. Absent while it is still
     * pending, and absent from every tool call that is not a question.
     *
     * `answers` alone cannot carry this. An observing client never had the
     * answers to begin with, and a question that expired, was dismissed, or
     * failed has none to have — so "no answers" describes four different
     * endings, and the renderer that treated them as one drew a green
     * "Question answered" over a question nobody answered (DOR-1293).
     */
    questionOutcome: QuestionOutcomeSchema.optional(),
    timeoutMs: z.number().optional().describe('Approval timeout duration in milliseconds'),
    /** Server timestamp (ms since epoch) when the approval timer started. Used for drift-free countdown. */
    approvalStartedAt: z.number().optional(),
    /**
     * Server-authoritative ms left before auto-deny, present on recovery re-emit/pull.
     * When set, the countdown derives its deadline as `Date.now() + approvalRemainingMs`
     * so a reconnect resumes at the true offset instead of resetting from
     * `approvalStartedAt + timeoutMs`. Covers both `approval` and `question` interactions
     * (both ride on this tool_call part). Client-only — never serialized to the transcript.
     */
    approvalRemainingMs: z.number().optional(),
    /**
     * True once nobody answered inside the budget and the agent is simply
     * waiting (spec `ask-parks-on-timeout`). Carried from the pending-interaction
     * DTO, never derived here: a parked DTO ships NO `timeoutMs` while its
     * `approvalRemainingMs` counts down to the four-hour ceiling, so a card that
     * read that remainder against the ten-minute budget the turn supplied
     * announced "228:59 remaining" with a draining bar on every reload
     * mid-park. Client-only, like `approvalRemainingMs` — never serialized to
     * the transcript.
     */
    approvalParked: z.boolean().optional(),
    // SDK-provided rich context for approval UI
    approvalTitle: z.string().optional().describe('Full permission prompt sentence from SDK'),
    approvalDisplayName: z.string().optional().describe('Short noun phrase for the tool action'),
    approvalDescription: z.string().optional().describe('Human-readable subtitle from SDK'),
    approvalBlockedPath: z.string().optional().describe('File path that triggered the permission'),
    approvalDecisionReason: z
      .string()
      .optional()
      .describe('Why this permission request was triggered'),
    approvalRequestCode: z
      .string()
      .optional()
      .describe('Server-derived display code for the pending request'),
    approvalHasSuggestions: z.boolean().optional().describe('Whether "Always Allow" is available'),
    /**
     * How far this card's "Always Allow" reaches, carried through so the button
     * can name it. See {@link AlwaysAllowScopeSchema}; absent when the runtime
     * offers no suggestions or the card predates the field.
     */
    approvalAlwaysAllowScope: AlwaysAllowScopeSchema.optional().describe(
      'Scope an accepted "Always Allow" grants — session, project, or the operator\'s global settings'
    ),
    /** See {@link AlwaysAllowBreadthSchema}; absent on a card that is not an MCP tool's. */
    approvalAlwaysAllowBreadth: AlwaysAllowBreadthSchema.optional().describe(
      'Whether "Always Allow" covers this MCP tool or every tool from its server'
    ),
    approvalAlwaysAllowAdds: z
      .array(z.string())
      .optional()
      .describe('What Always allow adds, one entry per change.'),
    approvalStartedByProgram: StartedByProgramSchema,
    approvalInputComplete: z
      .boolean()
      .optional()
      .describe("True when the runtime received the call's arguments."),
    /**
     * How an approval interaction was ANSWERED, folded from the resolving
     * `interaction_resolved` event. This is what gives an answered approval an
     * afterlife: the pending card leaves a one-line receipt at its
     * chronological place in the transcript instead of disappearing. Absent
     * while the ask is still pending, and for a `cancelled` clear (an SDK abort
     * supersedes the ask — nobody answered, so there is nothing to record).
     *
     * Permanent, not session-scoped: the server records the answer alongside
     * the turn it gated and re-applies it to history, so reopening the
     * conversation tomorrow shows the same receipt in the same place.
     */
    approvalOutcome: ToolApprovalOutcomeSchema.optional().describe(
      'How an approval was answered — drives the transcript receipt line'
    ),
    /**
     * Whether the denial carried the person's own words to the agent. Only the
     * server can say this, because only the server knows what was actually
     * delivered — so the receipt's "agent was told why" clause is a fact, not
     * an inference from the deny UI having a text field. Never set for an
     * `expired` outcome: a clock explains nothing.
     */
    approvalReasonGiven: z.boolean().optional(),
    /**
     * Server epoch ms when the approval was answered. Timestamps the receipt,
     * and paired with `approvalStartedAt` it states how long an `expired`
     * request waited before auto-denial.
     */
    approvalResolvedAt: z.number().optional(),
    hooks: z.array(HookPartSchema).optional(),
    /** Client-only: timestamp (ms since epoch) when tool_result was received. Never serialized. */
    completedAt: z.number().optional(),
    /**
     * MCP App reference (SEP-1865) when this tool result carries a `ui://` app.
     * Present only on claude-code sessions; its presence is what activates the
     * inline MCP-App renderer on this part. See {@link McpAppRefSchema}.
     */
    ui: McpAppRefSchema.optional(),
  })
  .openapi('ToolCallPart');

export type ToolCallPart = z.infer<typeof ToolCallPartSchema>;

// === Background Task Part (agent and bash) ===

export const BackgroundTaskPartSchema = z
  .object({
    type: z.literal('background_task'),
    taskId: z.string(),
    taskType: BackgroundTaskTypeSchema,
    status: BackgroundTaskStatusSchema,
    startedAt: z.number(),
    // Agent-specific
    description: z.string().optional(),
    toolUses: z.number().int().optional(),
    lastToolName: z.string().optional(),
    summary: z.string().optional(),
    /**
     * Tool-use id of the Task tool call that spawned this subagent. Used to
     * correlate forwarded `subagent_text_delta` events (which carry the same id
     * as `parentToolUseId`) back to this task. Only present for agent tasks.
     */
    toolUseId: z.string().optional(),
    /**
     * Live-streamed subagent text, accumulated from forwarded `subagent_text_delta`
     * events while the subagent runs (SDK `forwardSubagentText`). Client-only —
     * not persisted to the transcript, so it is absent on session reload.
     */
    subagentText: z.string().optional(),
    // Bash-specific
    command: z.string().optional(),
    // Shared
    durationMs: z.number().int().optional(),
    /**
     * Housekeeping work the runtime asked hosts to keep out of activity
     * indicators (SDK 0.3.247+, claude-code only). Absent means ordinary work.
     * Indicators exclude these; a housekeeping task that FAILS is shown like
     * any other failure, so the exclusion is never allowed to hide breakage.
     */
    ambient: z.boolean().optional(),
  })
  .openapi('BackgroundTaskPart');

export type BackgroundTaskPart = z.infer<typeof BackgroundTaskPartSchema>;

export const ThinkingPartSchema = z
  .object({
    type: z.literal('thinking'),
    text: z.string(),
    isStreaming: z.boolean().optional(),
    elapsedMs: z.number().int().optional(),
  })
  .openapi('ThinkingPart');

export type ThinkingPart = z.infer<typeof ThinkingPartSchema>;

export const ErrorPartSchema = z
  .object({
    type: z.literal('error'),
    message: z.string(),
    category: ErrorCategorySchema.optional(),
    details: z.string().optional(),
    /**
     * The originating `error` event's code, when it had one. Carried so a
     * renderer can tell a survivable note (see `NON_FATAL_ERROR_CODES`) from a
     * failure without parsing `details`.
     */
    code: z.string().optional(),
    /** The originating `error` event's `reason`, when it had one. */
    reason: z.string().optional(),
  })
  .openapi('ErrorPart');

export type ErrorPart = z.infer<typeof ErrorPartSchema>;

export const ElicitationPartSchema = z
  .object({
    type: z.literal('elicitation'),
    interactionId: z.string(),
    serverName: z.string(),
    message: z.string(),
    mode: ElicitationModeSchema.optional(),
    url: z.string().optional(),
    elicitationId: z.string().optional(),
    requestedSchema: z.record(z.string(), z.unknown()).optional(),
    status: z.enum(['pending', 'submitted', 'complete']),
    action: ElicitationActionSchema.optional(),
    content: z.record(z.string(), z.unknown()).optional(),
    /** Server timestamp (ms since epoch) when the elicitation timer started; present on recovery re-emit/pull. */
    startedAt: z.number().optional(),
    /**
     * Server-authoritative ms left before auto-deny, present on recovery re-emit/pull.
     * When set, a reconnect resumes the countdown at the true offset instead of
     * resetting. Client-only — never serialized to the transcript.
     */
    remainingMs: z.number().optional(),
    /**
     * The full budget the prompt was given — what `remainingMs` is a remainder
     * OF, so a card can anchor to `startedAt + timeoutMs` instead of counting
     * from whenever it was built. Carried for the same reason the tool-call part
     * carries it, and kept in step with it: the wire member carries the budget
     * for all three interaction kinds (DOR-1442), and a fold that dropped it
     * here would make the elicitation the one kind whose deadline stopped at the
     * client.
     */
    timeoutMs: z.number().optional(),
  })
  .openapi('ElicitationPart');

export type ElicitationPart = z.infer<typeof ElicitationPartSchema>;

/**
 * A message part for an agent-initiated DESTRUCTIVE capability call held
 * in-session, awaiting the operator's decision (DOR-939). It carries the same
 * {@link PendingApprovalSchema} the dashboard renders, so the inline card is the
 * dashboard card in the transcript — approving it resolves the SAME `approvalId`
 * through the capability decision route, not the SDK `approveTool` path.
 *
 * The matching `capability_approval_resolved` ends the part, and how depends on
 * its outcome: a decision (or an expiry) drops it, while a `timeout` keeps it as
 * the terminal note below — the one ending where the request outlives the hold.
 */
export const CapabilityApprovalPartSchema = z
  .object({
    type: z.literal('capability_approval'),
    /** The pending approval to render inline, identical to the dashboard card's. */
    approval: PendingApprovalSchema,
    /**
     * Set only when the hold ran out its cap before anyone answered (DOR-987).
     * The inline card stops being actionable and says where the request still
     * lives; every other ending retires the part outright, because a granted,
     * denied or expired request is gone from the approvals list too.
     */
    outcome: z.literal('timeout').optional(),
  })
  .openapi('CapabilityApprovalPart');

/** Inferred type for {@link CapabilityApprovalPartSchema}. */
export type CapabilityApprovalPart = z.infer<typeof CapabilityApprovalPartSchema>;

/**
 * A message part for an OAuth sign-in an agent asked for mid-conversation
 * (DOR-1004) — the sign-in link and its custody disclosure, drawn as a card in
 * the chat instead of pasted into the reply.
 *
 * One card per `(agentId, serverName)`: a second `mcp_signin_required` for the
 * same server updates this part rather than stacking a new one, so a retried
 * sign-in never leaves a dead link on screen above the live one.
 *
 * `outcome` is set by the matching `mcp_signin_resolved`, and turns the card into
 * a compact terminal RECEIPT — for BOTH endings, which is the point. A connected
 * sign-in used to retire the part outright, on the reasoning that the agent was
 * already back at work; that reasoning was wrong. Retiring it erased the payoff
 * ("Connected — 7 tools") about a second after it appeared, and with it the only
 * record in the transcript that anything had been authorized at all — a person
 * coming back from their browser found a conversation that never mentioned the
 * sign-in. The receipt is what makes the transcript honest about what was
 * connected, and when.
 */
export const McpSigninPartSchema = z
  .object({
    type: z.literal('mcp_signin'),
    /** The managed server being signed in to. */
    serverName: z.string(),
    /** ULID of the agent that owns the server. */
    agentId: z.string(),
    /** The sign-in flow this card drives. */
    flowId: z.string(),
    /** The sign-in link, rendered below the disclosure. */
    authorizeUrl: SigninUrlSchema,
    /** The custody disclosure, rendered above the link. */
    disclosure: z.string(),
    /** Set once the sign-in ended; the card becomes a terminal receipt. */
    outcome: McpSigninOutcomeSchema.optional(),
    /** Tools the server exposes, when the connect probe found out. */
    toolCount: z.number().int().nonnegative().optional(),
  })
  .openapi('McpSigninPart');

/** Inferred type for {@link McpSigninPartSchema}. */
export type McpSigninPart = z.infer<typeof McpSigninPartSchema>;

/**
 * A message part representing a memory recall event surfaced by the SDK's
 * memory supervisor. Rendered as a collapsible indicator in the chat timeline.
 */
export const MemoryRecallPartSchema = z
  .object({
    type: z.literal('memory_recall'),
    mode: z.enum(['select', 'synthesize']),
    memories: z.array(MemoryEntrySchema),
    /** Mirrors ThinkingPartSchema — drives auto-collapse in MemoryRecallBlock when streaming ends. */
    isStreaming: z.boolean().optional(),
  })
  .openapi('MemoryRecallPart');

/** Inferred type for {@link MemoryRecallPartSchema}. */
export type MemoryRecallPart = z.infer<typeof MemoryRecallPartSchema>;

/**
 * A read-only chip in the message stream marking a tool call that was denied
 * before execution — by the auto-mode safety classifier, or because a
 * backgrounded subagent had no one to ask. Distinct from a user-issued denial:
 * it carries no actions and offers no re-approval path. Sourced from the
 * `permission_denied` StreamEvent, which reaches both the live turn and a
 * reopened transcript (DOR-795).
 */
export const PermissionDeniedPartSchema = z
  .object({
    type: z.literal('permission_denied'),
    /** SDK tool-use id of the denied call. */
    toolCallId: z.string(),
    /** Name of the tool that was denied (e.g. `'Bash'`). */
    toolName: z.string(),
    /** Discriminator for why the call was denied (e.g. `'classifier'`, `'asyncAgent'`, `'rule'`). */
    reasonType: z.string().optional(),
    /** Human-readable reason from the deciding component, when available. */
    reason: z.string().optional(),
    /** The rejection message returned to the model in the tool_result. */
    message: z.string(),
    ...deniedAgentShape,
  })
  .openapi('PermissionDeniedPart');

/** Inferred type for {@link PermissionDeniedPartSchema}. */
export type PermissionDeniedPart = z.infer<typeof PermissionDeniedPartSchema>;

/**
 * A lasting notice in the conversation that a turn ran on another model than
 * the session names (DOR-2636). Sourced from the `model_substituted` session
 * event, which reaches the live turn and, recorded durably, a reopened one.
 */
export const ModelSubstitutedPartSchema = z
  .object({
    type: z.literal('model_substituted'),
    ...ModelSubstitutedEventSchema.shape,
  })
  .openapi('ModelSubstitutedPart');

/** Inferred type for {@link ModelSubstitutedPartSchema}. */
export type ModelSubstitutedPart = z.infer<typeof ModelSubstitutedPartSchema>;

/**
 * A lasting notice, once per chat, that a project's own OpenCode add-ons are
 * off (DOR-4404). Sourced from the `project_addons_off` session event, which
 * reaches the live turn and, recorded durably, a reopened one.
 */
export const ProjectAddonsOffPartSchema = z
  .object({
    type: z.literal('project_addons_off'),
    ...ProjectAddonsOffEventSchema.shape,
  })
  .openapi('ProjectAddonsOffPart');

/** Inferred type for {@link ProjectAddonsOffPartSchema}. */
export type ProjectAddonsOffPart = z.infer<typeof ProjectAddonsOffPartSchema>;

/**
 * The lasting line under a stopped turn that names the background commands
 * the Stop could not end (DOR-3285). Sourced from `work_left_running`, with
 * each later `work_left_ended` folded in as that task's `ended`.
 */
export const WorkLeftRunningPartSchema = z
  .object({
    type: z.literal('work_left_running'),
    tasks: z.array(
      WorkLeftTaskSchema.extend({
        /** Set once the command has ended; absent while it still runs. */
        ended: WorkLeftEndStatusSchema.optional(),
      })
    ),
  })
  .openapi('WorkLeftRunningPart');

/** Inferred type for {@link WorkLeftRunningPartSchema}. */
export type WorkLeftRunningPart = z.infer<typeof WorkLeftRunningPartSchema>;

/**
 * An inline row in the message stream marking a context-window compaction.
 * Sourced from the `compact_boundary` session event on success (carrying the
 * SDK `compact_metadata`), or synthesized from an `operation_progress`
 * `{ operation: 'compaction', state: 'failed' }` on failure (no boundary
 * fires). The renderer shows "Compacted — N tokens summarized (manual/auto)"
 * or, when `failed`, an error surface carrying `error`.
 */
export const CompactBoundaryPartSchema = z
  .object({
    type: z.literal('compact_boundary'),
    /** What triggered compaction: `'manual'` (user ran /compact) or `'auto'` (context pressure). */
    trigger: z.enum(['manual', 'auto']).optional(),
    /** Context tokens occupying the window immediately before compaction. */
    preTokens: z.number().int().optional(),
    /** Context tokens remaining after the summary replaced the history. */
    postTokens: z.number().int().optional(),
    /** Wall-clock duration of the compaction, in milliseconds. */
    durationMs: z.number().int().optional(),
    ...agentCompactionShape,
    /** Set when compaction failed — the row renders as an error surface. */
    failed: z.boolean().optional(),
    /** Human-readable failure detail (SDK `compact_error`); present when `failed`. */
    error: z.string().optional(),
  })
  .openapi('CompactBoundaryPart');

/** Inferred type for {@link CompactBoundaryPartSchema}. */
export type CompactBoundaryPart = z.infer<typeof CompactBoundaryPartSchema>;

/**
 * A picture in a message — generated by the model, or handed back by a tool.
 *
 * A reference, not a payload: see {@link sessionImageShape} for why the bytes
 * live behind `url` and may never travel in the part. Rendering one is a fetch
 * the browser caches; re-reading a transcript costs nothing extra.
 */
export const ImagePartSchema = z
  .object({ type: z.literal('image'), ...sessionImageShape })
  .openapi('ImagePart');

/** Inferred type for {@link ImagePartSchema}. */
export type ImagePart = z.infer<typeof ImagePartSchema>;

export const MessagePartSchema = z.discriminatedUnion('type', [
  TextPartSchema,
  ImagePartSchema,
  ToolCallPartSchema,
  BackgroundTaskPartSchema,
  ThinkingPartSchema,
  ErrorPartSchema,
  ElicitationPartSchema,
  CapabilityApprovalPartSchema,
  McpSigninPartSchema,
  MemoryRecallPartSchema,
  PermissionDeniedPartSchema,
  ModelSubstitutedPartSchema,
  ProjectAddonsOffPartSchema,
  z.object({ type: z.literal('opencode_helpers_off') }).openapi('OpenCodeHelpersOffPart'),
  WorkLeftRunningPartSchema,
  CompactBoundaryPartSchema,
]);

export type MessagePart = z.infer<typeof MessagePartSchema>;

// === Message Type ===

export const MessageTypeSchema = z
  .enum(['command', 'compaction', 'local_command_output'])
  .openapi('MessageType');

export type MessageType = z.infer<typeof MessageTypeSchema>;

// === Chat History Types ===

export const HistoryToolCallSchema = z
  .object({
    toolCallId: z.string(),
    toolName: z.string(),
    input: z.string().optional(),
    result: z.string().optional(),
    progressOutput: z.string().optional(),
    /**
     * How the call ended. Was the literal `'complete'` until DOR-1293, on the
     * theory that history only ever holds finished calls — but "finished" and
     * "succeeded" are not the same thing, and stamping every recorded call
     * `complete` is what put a green check on tools that were denied, timed
     * out, or failed. Runtimes that already knew better had to launder the
     * truth through `result` alone (see OpenCode's `session-mapper`).
     */
    ...TimingFields,
    status: ToolCallStatusSchema,
    questions: z.array(QuestionItemSchema).optional(),
    answers: z.record(z.string(), z.string()).optional(),
    /** How the question ended — see {@link ToolCallPartSchema}'s own field. */
    questionOutcome: QuestionOutcomeSchema.optional(),
    /**
     * How a permission prompt that gated this tool was ANSWERED — the durable
     * half of the transcript receipt.
     *
     * The ask happened in DorkOS, so no runtime's own transcript carries it: a
     * log-backed runtime folds it out of the DorkOS event stream, and
     * claude-code's JSONL-derived history has it overlaid from the same
     * recorded answers. Absent on every tool nobody was asked about.
     *
     * Its presence is ALSO what marks this tool call as an approval — the
     * client maps it to `interactiveType: 'approval'`, exactly as `questions`
     * marks a `'question'`. An outcome is only ever minted for an interaction
     * the server said was an approval, so no second field is needed to say so.
     */
    approvalOutcome: ToolApprovalOutcomeSchema.optional(),
    /** Epoch ms the answer landed. Timestamps the receipt. */
    approvalResolvedAt: z.number().optional(),
    /**
     * Whether the person's own words rode along with the denial. The durable
     * half of the receipt's "agent was told why" clause, so a conversation
     * reopened tomorrow reads exactly as it did live.
     */
    approvalReasonGiven: z.boolean().optional(),
    /**
     * Epoch ms the permission prompt was raised. With `approvalResolvedAt` it
     * says how long an `expired` request waited before being auto-denied.
     */
    approvalStartedAt: z.number().optional(),
  })
  .openapi('HistoryToolCall');

export type HistoryToolCall = z.infer<typeof HistoryToolCallSchema>;

/**
 * Metadata describing a context-window compaction, captured from the durable
 * transcript's `compact_boundary` system record (SDK `compactMetadata`) and
 * attached to the `compaction` history message so the renderer can show
 * "Context compacted · N tokens · manual". All fields are optional — an older
 * transcript without the boundary record (or a malformed one) still yields a
 * bare `compaction` row.
 */
export const CompactMetadataSchema = z
  .object({
    ...TimingFields,
    /** What triggered compaction: `'manual'` (user ran /compact) or `'auto'` (context pressure). */
    trigger: z.enum(['manual', 'auto']).optional(),
    /** Context tokens occupying the window immediately before compaction. */
    preTokens: z.number().int().optional(),
    /** Context tokens remaining after the summary replaced the history. */
    postTokens: z.number().int().optional(),
    /** Wall-clock duration of the compaction, in milliseconds. */
    durationMs: z.number().int().optional(),
    ...agentCompactionShape,
  })
  .openapi('CompactMetadata');

/** Inferred type for {@link CompactMetadataSchema}. */
export type CompactMetadata = z.infer<typeof CompactMetadataSchema>;

export const HistoryMessageSchema = z
  .object({
    id: z.string(),
    role: z.enum(['user', 'assistant']),
    content: z.string(),
    toolCalls: z.array(HistoryToolCallSchema).optional(),
    parts: z.array(MessagePartSchema).optional(),
    timestamp: z.string().optional(),
    messageType: MessageTypeSchema.optional(),
    /** Compaction metadata — present on `compaction` messages when the transcript records the boundary. */
    compactMetadata: CompactMetadataSchema.optional(),
    commandName: z.string().optional(),
    commandArgs: z.string().optional(),
    /**
     * Messages another chat sent, when this user message carried them (spec
     * `spin-off-chats` §2). Stamped by the server only where a fence's nonce
     * matches its own record of the send; the app draws the sender from here
     * and never from the text.
     */
    chatMessages: z.array(ChatMessageStampSchema).optional(),
    /**
     * The room post this user message carried into a room-attached chat
     * (DOR-2113). The runtime records which entry; the server fills in the
     * room and its author. The app draws the sender from here, never "You"
     * unless the room says the person wrote it.
     */
    roomMessage: RoomMessageStampSchema.optional(),
    /**
     * Where this user message came from, when no person in this chat typed it
     * (DOR-3019). The app draws the source from here, never "You".
     */
    promptSource: PromptSourceSchema.optional(),
  })
  .openapi('HistoryMessage');

export type HistoryMessage = z.infer<typeof HistoryMessageSchema>;

/**
 * How many of a session's newest messages a hydration snapshot carries
 * (DOR-2889). Older ones are read a page at a time, on request.
 */
export const HISTORY_WINDOW_LIMIT = 150;

/** How many earlier messages one page of a session's history holds. */
export const HISTORY_PAGE_LIMIT = 100;

/**
 * A history read: the whole history, or the part a {@link HistoryReadQuery}
 * asked for.
 *
 * - `since` a message: `tail` is set when the server found that message, and
 *   `messages` then starts at it and runs to the end, so the caller keeps what
 *   it already holds before it and replaces the rest. When the server did not
 *   find it, the answer is the whole history, without `tail` (DOR-2890).
 * - `before` a message: the page directly older than it, with
 *   `earlierMessages` (DOR-2889).
 * - `newest`: the newest {@link HISTORY_WINDOW_LIMIT} messages, with
 *   `earlierMessages` when older ones exist.
 *
 * So only a read that asked for nothing, or a `since` that missed, is whole.
 */
export const HistoryReadSchema = z
  .object({
    messages: z.array(HistoryMessageSchema),
    tail: z.boolean().optional(),
    /** Only for a person's explicit lookup of one accepted command by its message id. */
    packageCommandRetry: PackageCommandRetryInputSchema.optional(),
    /**
     * How many messages precede the first one here, on a page (`before`) or the
     * newest window (`newest`). Absent means none, or that this is a tail.
     */
    earlierMessages: z.number().int().nonnegative().optional(),
  })
  .openapi('HistoryRead');

export type HistoryRead = z.infer<typeof HistoryReadSchema>;

/**
 * Which part of a history to read (see `Transport.getMessages`): a tail from a
 * message (`since`), the page older than a message (`before`), or the newest
 * window (`newest`). Each answers less than the whole history, except a
 * `since` the server cannot find (see {@link HistoryReadSchema}).
 */
export interface HistoryReadQuery {
  since?: string;
  before?: string;
  newest?: boolean;
  packageCommandMessageId?: string;
  packageCommandSource?: 'restored';
}

// === Command Types ===

export const CommandEntrySchema = z
  .object({
    /** Exact revision of a verified local installation, carried from picker to Send. */
    packageCommandReference: PackageCommandReferenceSchema.optional(),
    namespace: z.string().optional(),
    command: z.string().optional(),
    fullCommand: z.string(),
    description: z.string(),
    argumentHint: z.string().optional(),
    /**
     * Alternate names that resolve to this command (SDK `SlashCommand.aliases`,
     * e.g. `/cost` and `/stats` both resolve to `/usage`). The palette includes
     * these in its fuzzy match so any agent's command vocabulary works (DOR-108).
     */
    aliases: z.array(z.string()).optional(),
    allowedTools: z.array(z.string()).optional(),
    filePath: z.string().optional(),
  })
  .openapi('CommandEntry');

export type CommandEntry = z.infer<typeof CommandEntrySchema>;

export const CommandRegistrySchema = z
  .object({
    commands: z.array(CommandEntrySchema),
    lastScanned: z.string(),
  })
  .openapi('CommandRegistry');

export type CommandRegistry = z.infer<typeof CommandRegistrySchema>;

// === File Listing Types ===

export const FileListQuerySchema = z
  .object({
    cwd: z.string().min(1),
  })
  .openapi('FileListQuery');

export type FileListQuery = z.infer<typeof FileListQuerySchema>;

/**
 * Query for the raw media-file route (`GET /api/files/raw`) that streams a local
 * image or PDF for the canvas. `path` is resolved within and confined to `cwd`
 * server-side, and only image/PDF content types are served.
 */
export const RawFileQuerySchema = z
  .object({
    cwd: z.string().min(1),
    path: z.string().min(1),
  })
  .openapi('RawFileQuery');

export type RawFileQuery = z.infer<typeof RawFileQuerySchema>;

export const FileListResponseSchema = z
  .object({
    files: z.array(z.string()),
    truncated: z.boolean(),
    total: z.number().int(),
  })
  .openapi('FileListResponse');

export type FileListResponse = z.infer<typeof FileListResponseSchema>;

// === File Write (canvas file-backed editing) ===

export {
  WriteFileRequestSchema,
  WriteFileResponseSchema,
  FileDocumentSaveRequestSchema,
  FileDocumentSaveReceiptSchema,
  type WriteFileRequest,
  type WriteFileResponse,
  type FileDocumentSaveRequest,
  type FileDocumentSaveReceipt,
} from './file-save/schemas.js';

// === Workbench file service (tree + content + CRUD) ===
//
// Backs the right-panel workbench file explorer and viewers. Every route is
// confined to the session working directory via `validateBoundary`
// (double-validated against `cwd`); these DTOs only shape the wire payloads.

/**
 * A single entry in a workbench file-tree listing. `path` is relative to the
 * session `cwd` (POSIX-separated) so the client can re-request a child level or
 * open the file in a viewer. Directories carry `size: 0`.
 */
export const FileEntrySchema = z
  .object({
    /** Base name of the entry (no directory component). */
    name: z.string(),
    /** Path relative to `cwd`, POSIX-separated (e.g. `src/index.ts`). */
    path: z.string(),
    /** Whether the entry is a regular file or a directory. */
    type: z.enum(['file', 'dir']),
    /** Size in bytes (`0` for directories). */
    size: z.number().int().nonnegative(),
    /** Last-modified time as epoch milliseconds. */
    mtime: z.number().int().nonnegative(),
    /** True when the entry is (or resolves through) a symbolic link. */
    isSymlink: z.boolean(),
  })
  .openapi('FileEntry');

export type FileEntry = z.infer<typeof FileEntrySchema>;

/**
 * Query for `GET /api/files/tree` — lists one directory level (lazily) inside a
 * session's working directory. `path` selects the subdirectory to list
 * (relative to `cwd`, defaults to the root). `depth` bounds recursion (1 = the
 * immediate children only). `showHidden` reveals dotfiles and `.gitignore`d
 * entries, which are hidden by default.
 */
export const FileTreeQuerySchema = z
  .object({
    cwd: z.string().min(1),
    path: z.string().optional(),
    depth: z.coerce.number().int().min(1).max(8).optional().default(1),
    // Express delivers the flag as the string `'true'`/`'false'`. `z.coerce.boolean`
    // is unusable here — it maps ANY non-empty string (including `'false'`) to
    // true — so parse the literal explicitly; absent means the default (false).
    showHidden: z
      .enum(['true', 'false'])
      .optional()
      .transform((v) => v === 'true'),
  })
  .openapi('FileTreeQuery');

export type FileTreeQuery = z.infer<typeof FileTreeQuerySchema>;

/** Response for `GET /api/files/tree`: entries at (or under, for `depth > 1`) the requested level. */
export const FileTreeResponseSchema = z
  .object({
    entries: z.array(FileEntrySchema),
  })
  .openapi('FileTreeResponse');

export type FileTreeResponse = z.infer<typeof FileTreeResponseSchema>;

/**
 * Query for `GET /api/files/content` — reads a UTF-8 text file's content plus
 * its SHA-256 fingerprint. Distinct from `/raw` (media bytes): binary files are
 * rejected (415) and content larger than the server cap is rejected (413).
 */
export const FileContentQuerySchema = z
  .object({
    cwd: z.string().min(1),
    path: z.string().min(1),
  })
  .openapi('FileContentQuery');

export type FileContentQuery = z.infer<typeof FileContentQuerySchema>;

/** Response for `GET /api/files/content`: the decoded text, its hash, and encoding. */
export const FileContentResponseSchema = z
  .object({
    content: z.string(),
    /** SHA-256 hex of the UTF-8 content — the optimistic-concurrency fingerprint. */
    hash: z.string(),
    /** Text encoding of `content`. Always `'utf-8'` for now. */
    encoding: z.literal('utf-8'),
  })
  .openapi('FileContentResponse');

export type FileContentResponse = z.infer<typeof FileContentResponseSchema>;

/**
 * Request for `POST /api/files` — create a new file or directory inside a
 * session's working directory. Rejects with 409 if the target already exists.
 * `content` seeds a new file's bytes (ignored for `type: 'dir'`).
 */
export const CreateEntryRequestSchema = z
  .object({
    cwd: z.string().min(1),
    path: z.string().min(1),
    type: z.enum(['file', 'dir']),
    content: z.string().optional(),
  })
  .openapi('CreateEntryRequest');

export type CreateEntryRequest = z.infer<typeof CreateEntryRequestSchema>;

/** Response for a successful create: the created entry's path, relative to `cwd`. */
export const CreateEntryResponseSchema = z
  .object({
    ok: z.literal(true),
    path: z.string(),
  })
  .openapi('CreateEntryResponse');

export type CreateEntryResponse = z.infer<typeof CreateEntryResponseSchema>;

/**
 * Query for `DELETE /api/files` — delete a file or directory inside a session's
 * working directory. A non-empty directory requires `recursive: true`. Refuses
 * to delete the `cwd` root itself.
 */
export const DeleteEntryQuerySchema = z
  .object({
    cwd: z.string().min(1),
    path: z.string().min(1),
    // Parse the literal `'true'`/`'false'` rather than `z.coerce.boolean` — the
    // latter treats `'false'` as true, which would turn `recursive=false` into a
    // recursive delete (data loss). Absent means the default (false).
    recursive: z
      .enum(['true', 'false'])
      .optional()
      .transform((v) => v === 'true'),
  })
  .openapi('DeleteEntryQuery');

export type DeleteEntryQuery = z.infer<typeof DeleteEntryQuerySchema>;

/**
 * Request for `POST /api/files/rename` — move or rename an entry within a
 * session's working directory. Both `from` and `to` are boundary-validated.
 * Rejects with 409 if `to` already exists.
 */
export const RenameEntryRequestSchema = z
  .object({
    cwd: z.string().min(1),
    from: z.string().min(1),
    to: z.string().min(1),
  })
  .openapi('RenameEntryRequest');

/**
 * Request for `POST /api/files/copies` — copy an entry (file or directory,
 * recursively) within a session's working directory. Both `from` and `to` are
 * boundary-validated. Rejects with 404 when `from` is missing, 409 when `to`
 * already exists, and 400 when a directory would be copied into itself.
 */
export const CopyEntryRequestSchema = z
  .object({
    cwd: z.string().min(1),
    from: z.string().min(1),
    to: z.string().min(1),
  })
  .openapi('CopyEntryRequest');

/**
 * Request for `POST /api/files/reveal` — show an entry in the operating
 * system's file manager on the machine the server runs on. The path is
 * boundary-validated against `cwd`; nothing is read or written.
 */
export const RevealEntryRequestSchema = z
  .object({
    cwd: z.string().min(1),
    path: z.string().min(1),
  })
  .openapi('RevealEntryRequest');

// ---------------------------------------------------------------------------
// Diff review (DOR-212) — per-hunk agent-edit review surface
// ---------------------------------------------------------------------------

/**
 * How a diff baseline was resolved, in descending precision (DOR-212 §Q1):
 * - `pre-tool` — the exact bytes captured at the runtime's pre-tool boundary
 *   before the agent's first edit to this file (the primary, precise base);
 * - `reconstructed` — rebuilt by reverse-applying an `Edit`/`MultiEdit` tool
 *   input against current disk when no snapshot exists;
 * - `head` — the file's content at git `HEAD` (fallback, or the user-toggled
 *   compare mode);
 * - `empty` — no baseline found, so the whole file reads as added.
 */
export const DiffBaselineOriginSchema = z.enum(['pre-tool', 'reconstructed', 'head', 'empty']);

export type DiffBaselineOrigin = z.infer<typeof DiffBaselineOriginSchema>;

/**
 * Query for `GET /api/diff/baseline` — resolves the pre-edit baseline for a file
 * and returns it alongside the current disk content, both for the text-diff
 * surface. `mode` selects the base: `session` (default) uses the per-session
 * snapshot with the reconstruct→HEAD→empty fallback ladder; `head` forces the
 * git-HEAD compare.
 */
export const DiffBaselineQuerySchema = z
  .object({
    cwd: z.string().min(1),
    path: z.string().min(1),
    /** Session whose pre-edit snapshot to diff against; keyed `(sessionId, path)`. */
    sessionId: z.string().min(1),
    mode: z.enum(['session', 'head']).optional().default('session'),
  })
  .openapi('DiffBaselineQuery');

export type DiffBaselineQuery = z.infer<typeof DiffBaselineQuerySchema>;

/**
 * Response for `GET /api/diff/baseline`: the resolved `baseline` text and the
 * `current` disk text, each with its SHA-256 fingerprint. `currentHash` is the
 * optimistic-concurrency token a later reject write (`PUT /api/files/content`)
 * passes as `expectedHash`, so a file that changed under the diff yields a
 * 409-refresh rather than a blind clobber.
 */
export const DiffBaselineResponseSchema = z
  .object({
    baseline: z.string(),
    baselineHash: z.string(),
    current: z.string(),
    currentHash: z.string(),
    capturedFrom: DiffBaselineOriginSchema,
  })
  .openapi('DiffBaselineResponse');

export type DiffBaselineResponse = z.infer<typeof DiffBaselineResponseSchema>;

/**
 * Request for `POST /api/diff/baseline/advance` — advance a file's baseline to
 * its current disk content (finish-review), so subsequent agent edits diff from
 * the just-reviewed state. A no-op when no baseline exists for the pair.
 */
export const AdvanceDiffBaselineRequestSchema = z
  .object({
    cwd: z.string().min(1),
    path: z.string().min(1),
    sessionId: z.string().min(1),
  })
  .openapi('AdvanceDiffBaselineRequest');

export type AdvanceDiffBaselineRequest = z.infer<typeof AdvanceDiffBaselineRequestSchema>;

/**
 * Query for `GET /api/diff/pending` — lists the files a session has a live
 * baseline for that still differ from disk (i.e. unreviewed agent edits). Powers
 * explorer "agent touched this" badges and a review count.
 */
export const DiffPendingQuerySchema = z
  .object({
    cwd: z.string().min(1),
    sessionId: z.string().min(1),
  })
  .openapi('DiffPendingQuery');

export type DiffPendingQuery = z.infer<typeof DiffPendingQuerySchema>;

/** Response for `GET /api/diff/pending`: `cwd`-relative paths with pending agent edits. */
export const DiffPendingResponseSchema = z
  .object({
    files: z.array(z.string()),
  })
  .openapi('DiffPendingResponse');

export type DiffPendingResponse = z.infer<typeof DiffPendingResponseSchema>;

/**
 * Query for `GET /api/diff/baseline/raw` — streams a file's BASELINE image
 * bytes (its pre-edit snapshot, or its git-HEAD content when no snapshot
 * exists) for the image-diff surface's "before" layer. Only media types are
 * served (the `GET /api/files/raw` allowlist); 404 when no baseline exists.
 * Current bytes come from `GET /api/files/raw`.
 */
export const DiffBaselineRawQuerySchema = z
  .object({
    cwd: z.string().min(1),
    path: z.string().min(1),
    /** Session whose pre-edit snapshot to serve; keyed `(sessionId, path)`. */
    sessionId: z.string().min(1),
  })
  .openapi('DiffBaselineRawQuery');

export type DiffBaselineRawQuery = z.infer<typeof DiffBaselineRawQuerySchema>;

/**
 * Request for `POST /api/diff/revert` — restore a file's baseline bytes to
 * disk, whole-file (the image diff's "reject"). Binary-safe, unlike the
 * text-oriented `PUT /api/files/content`: the server writes the snapshot's own
 * bytes (git-HEAD fallback), so no bytes travel from the client. Refused (404)
 * when no restorable baseline exists — an image the agent created this session
 * has no previous version, and the revert never deletes files.
 */
export const RevertDiffBaselineRequestSchema = z
  .object({
    cwd: z.string().min(1),
    path: z.string().min(1),
    sessionId: z.string().min(1),
  })
  .openapi('RevertDiffBaselineRequest');

export type RevertDiffBaselineRequest = z.infer<typeof RevertDiffBaselineRequestSchema>;

export type RenameEntryRequest = z.infer<typeof RenameEntryRequestSchema>;

export type CopyEntryRequest = z.infer<typeof CopyEntryRequestSchema>;

export type RevealEntryRequest = z.infer<typeof RevealEntryRequestSchema>;

/** Response for a successful delete or rename. */
export const FileMutationResponseSchema = z
  .object({
    ok: z.literal(true),
  })
  .openapi('FileMutationResponse');

export type FileMutationResponse = z.infer<typeof FileMutationResponseSchema>;

// === Workbench browser: local-HTML serving + localhost proxy (DOR-216) ===

/**
 * Request for `POST /api/workbench/sign` — mint a short-lived signed URL the
 * embedded browser loads in an opaque-origin sandbox (ADR 260708-185519).
 *
 * Two scopes, discriminated on `kind`:
 * - `serve`: static-serve local HTML from the session's working directory
 *   (`cwd`), rooted at `path` so relative assets resolve. The signed URL — not
 *   the API's cookie/header auth — authorizes the request, because a sandboxed
 *   (no `allow-same-origin`) iframe carries no credentials by design.
 * - `proxy`: open (or reuse) a preview listener in front of a localhost dev
 *   server bound to `port`. The host is pinned to loopback server-side (no
 *   arbitrary-host SSRF); the token carries only the port, and authorizes that
 *   listener and no other.
 */
export const WorkbenchSignRequestSchema = z
  .discriminatedUnion('kind', [
    z.object({
      kind: z.literal('serve'),
      cwd: z.string().min(1),
      /** Initial file to open, relative to `cwd` (defaults to `index.html`). */
      path: z.string().optional(),
    }),
    z.object({
      kind: z.literal('proxy'),
      /** Localhost dev-server port to proxy (1–65535). */
      port: z.number().int().min(1).max(65535),
    }),
  ])
  .openapi('WorkbenchSignRequest');

export type WorkbenchSignRequest = z.infer<typeof WorkbenchSignRequestSchema>;

/**
 * Response for `POST /api/workbench/sign`: the URL the embedded browser should
 * load, or an honest reason there isn't one.
 *
 * A `serve` request always gets a URL. A `proxy` request gets the bootstrap URL
 * of a preview listener — a whole origin of its own, so the dev server's
 * root-absolute assets, its router and its live-reload socket all resolve. When
 * no such origin can be offered, `url` is `null` and `unavailable` says why, so
 * the browser can put a sentence on screen instead of a blank frame.
 */
export const WorkbenchSignResponseSchema = z
  .object({
    /** The URL to load as an iframe `src`, or `null` when none can be offered. */
    url: z.string().nullable(),
    /**
     * Why there is no URL:
     * - `tunnel` — the caller reached DorkOS through a tunnel or a hub's front
     *   door, which publishes one address and not the preview's.
     * - `no-port` — every port in the configured preview range is in use.
     */
    unavailable: z.enum(['tunnel', 'no-port']).optional(),
  })
  .openapi('WorkbenchSignResponse');

export type WorkbenchSignResponse = z.infer<typeof WorkbenchSignResponseSchema>;

/**
 * Request for `POST /api/workbench/port-checks` — ask whether a loopback port has a
 * server on it before the embedded browser frames it. A dead port would
 * otherwise render as a blank frame with nothing to explain it.
 *
 * The port is the only input: the host is pinned to loopback server-side, so
 * this can never be aimed at another machine, and the probe opens a TCP
 * connection and closes it without sending anything.
 */
export const WorkbenchProbeRequestSchema = z
  .object({
    /** Loopback port to check (1–65535). */
    port: z.number().int().min(1).max(65535),
  })
  .openapi('WorkbenchProbeRequest');

export type WorkbenchProbeRequest = z.infer<typeof WorkbenchProbeRequestSchema>;

/** Response for `POST /api/workbench/port-checks`: whether the port accepted a connection. */
export const WorkbenchProbeResponseSchema = z
  .object({
    /** True when something on this machine accepted a connection on that port. */
    listening: z.boolean(),
  })
  .openapi('WorkbenchProbeResponse');

export type WorkbenchProbeResponse = z.infer<typeof WorkbenchProbeResponseSchema>;

/**
 * Why DorkOS served a page WITHOUT its two frame scripts (the page channel,
 * `window.dorkos.channel`, and the DevTools shim). Stable codes: the canvas maps
 * each to one line of copy and agents read them back.
 *
 * - `csp` — an enforcing Content-Security-Policy does not allow inline scripts,
 *   or the page declares a policy in a `<meta>` tag.
 * - `encoding` — the page is not UTF-8 (by header, `<meta charset>` or bytes).
 * - `oversize` — the page is over {@link FRAME_SCRIPT_HTML_MAX_BYTES}.
 * - `no-head` — the page has no explicit `<head>` tag to put the scripts in.
 * - `markup` — something before or inside the `<head>` (or between `</head>`
 *   and the body) is outside what the injector can place a script after safely.
 * - `fixed-source` — the scripts themselves failed their own build-time check.
 */
/**
 * The largest HTML page DorkOS adds its frame scripts to (bytes). The server's
 * buffering cap and the `oversize` copy both read this one number.
 */
export const FRAME_SCRIPT_HTML_MAX_BYTES = 5 * 1024 * 1024;

export const FrameBridgeRefusalSchema = z
  .enum(['csp', 'encoding', 'oversize', 'no-head', 'markup', 'fixed-source'])
  .openapi('FrameBridgeRefusal');

export type FrameBridgeRefusal = z.infer<typeof FrameBridgeRefusalSchema>;

/**
 * Request for `POST /api/workbench/bridge` — what DorkOS decided the last time
 * it served this page into a frame. Names the page the way the embedded browser
 * opened it: a file under a session's `cwd`, or a path on a localhost dev
 * server's port.
 */
export const WorkbenchBridgeStatusRequestSchema = z
  .discriminatedUnion('kind', [
    z.object({
      kind: z.literal('serve'),
      cwd: z.string().min(1).max(4096),
      /** The file, relative to `cwd` or absolute inside it. */
      path: z.string().min(1).max(4096),
    }),
    z.object({
      kind: z.literal('proxy'),
      /** The dev server's own port (1–65535), not the preview listener's. */
      port: z.number().int().min(1).max(65535),
      /** The path (and query, which is ignored) the frame opened. */
      path: z.string().max(8192),
    }),
  ])
  .openapi('WorkbenchBridgeStatusRequest');

export type WorkbenchBridgeStatusRequest = z.infer<typeof WorkbenchBridgeStatusRequestSchema>;

/**
 * Response for `POST /api/workbench/bridge`: `added` when the frame scripts went
 * in, `refused` with a stable `reason` when they did not, and `unknown` when
 * DorkOS has not served that page as HTML since it started (or no longer
 * remembers it).
 */
export const WorkbenchBridgeStatusResponseSchema = z
  .object({
    bridge: z.enum(['added', 'refused', 'unknown']),
    reason: FrameBridgeRefusalSchema.optional(),
  })
  .openapi('WorkbenchBridgeStatusResponse');

export type WorkbenchBridgeStatusResponse = z.infer<typeof WorkbenchBridgeStatusResponseSchema>;

// === Directory Browsing Types ===

export const BrowseDirectoryQuerySchema = z
  .object({
    path: z.string().min(1).optional(),
    showHidden: z.coerce.boolean().optional().default(false),
  })
  .openapi('BrowseDirectoryQuery');

export type BrowseDirectoryQuery = z.infer<typeof BrowseDirectoryQuerySchema>;

export const DirectoryEntrySchema = z
  .object({
    name: z.string(),
    path: z.string(),
    isDirectory: z.boolean(),
  })
  .openapi('DirectoryEntry');

export type DirectoryEntry = z.infer<typeof DirectoryEntrySchema>;

export const BrowseDirectoryResponseSchema = z
  .object({
    path: z.string(),
    entries: z.array(DirectoryEntrySchema),
    parent: z.string().nullable(),
  })
  .openapi('BrowseDirectoryResponse');

export type BrowseDirectoryResponse = z.infer<typeof BrowseDirectoryResponseSchema>;

// === Tunnel Status ===

export const TunnelStatusSchema = z
  .object({
    enabled: z.boolean(),
    connected: z.boolean(),
    /**
     * Whether a tunnel is OPEN, which is not the same as reachable.
     *
     * `connected` follows ngrok's own status callback, so it goes false for as
     * long as a live tunnel is dropped and reconnecting. Through `connected`
     * alone, that is indistinguishable from no tunnel at all — a reader shows
     * Remote Access as off, and a start it offers is refused with "already
     * running" (DOR-1738). `isRunning` is the difference: true with `connected`
     * false means reconnecting; both false means off.
     */
    isRunning: z.boolean(),
    url: z.string().nullable(),
    port: z.number().int().nullable(),
    startedAt: z.string().nullable(),
    authEnabled: z.boolean(),
    tokenConfigured: z.boolean(),
    domain: z.string().nullable(),
    /**
     * Which kind of forwarding is running: `byo` (the person's own ngrok
     * account), `managed` (DorkOS Cloud's credential), or `off`. Optional so a
     * reader of an older server still parses; absent reads as `byo` when a
     * tunnel is running, because that was the only kind there was.
     */
    mode: RemoteAccessModeSchema.optional(),
  })
  .openapi('TunnelStatus');

export type TunnelStatus = z.infer<typeof TunnelStatusSchema>;

// === Network Access (DOR-2930) ===

/**
 * Whether other devices on the same network can open DorkOS, and the addresses
 * they use. Read by Settings → Remote access; every write answers with it.
 */
export const LanAccessStatusSchema = z
  .object({
    /** The `server.lanAccess` setting: the person asked for it. */
    enabled: z.boolean(),
    /** Whether the network listener is open right now. */
    listening: z.boolean(),
    /** Whether the switch works on this computer at all (a Mac, for now). */
    supported: z.boolean(),
    /**
     * The environment setting that decides where DorkOS listens instead, e.g.
     * `DORKOS_HOST=0.0.0.0`, or `null`. While one is set the switch does nothing.
     */
    setByEnvironment: z.string().nullable(),
    /** The port other devices use, the same one this computer uses. */
    port: z.number().int(),
    /** This computer's Bonjour name, e.g. `studio.local`, when it has one. */
    localName: z.string().nullable(),
    /** This computer's current network addresses (IPv4), a backup for the name. */
    addresses: z.array(z.string()),
    /** Why the listener could not open, when it could not. */
    error: z.string().nullable(),
  })
  .openapi('LanAccessStatus');

export type LanAccessStatus = z.infer<typeof LanAccessStatusSchema>;

// === Remote Access Report ===

/**
 * Where remote access stands, from the listener's side (DOR-2086). One value,
 * and every surface that shows remote access reads it, so they cannot disagree.
 *
 * - `off` — nothing is forwarding, and nothing is meant to be.
 * - `opening` — a start is in progress; not reachable yet.
 * - `open` — forwarding is up and the address works.
 * - `draining` — closing: no new requests are taken, and requests already
 *   accepted are finishing before the listener closes.
 * - `blocked` — something must be fixed before it can open (for example the
 *   stored credential is missing, or login is required first). `reason` says
 *   what.
 * - `reconnecting` — the listener dropped and is coming back on its own.
 * - `asleep` — managed mode is selected, this computer is enrolled, and Cloud
 *   reports the tunnel closed. It describes the TUNNEL, never the computer: it
 *   does not mean the computer is asleep, and nothing here can wake one.
 */
export const RemoteAccessStateSchema = z
  .enum(['off', 'opening', 'open', 'draining', 'blocked', 'reconnecting', 'asleep'])
  .openapi('RemoteAccessState');

/** Where remote access stands. See {@link RemoteAccessStateSchema}. */
export type RemoteAccessState = z.infer<typeof RemoteAccessStateSchema>;

/**
 * Whether managed remote access can be offered on this computer at all.
 *
 * - `hidden` — not offered: the feature is off here, the computer is not
 *   linked, or Cloud does not offer it. No choice is shown.
 * - `available` — offered: a person may choose it.
 * - `unavailable` — offered in principle but not right now (for example Cloud
 *   could not be reached); shown as unavailable rather than hidden.
 *
 * Never gates the person's own ngrok setup, which works in every case.
 */
export const RemoteAccessAvailabilitySchema = z
  .enum(['hidden', 'available', 'unavailable'])
  .openapi('RemoteAccessAvailability');

/** Whether managed remote access can be offered. See {@link RemoteAccessAvailabilitySchema}. */
export type RemoteAccessAvailability = z.infer<typeof RemoteAccessAvailabilitySchema>;

/**
 * Where this computer's managed enrolment stands.
 *
 * - `none` — no person has approved managed access for this computer.
 * - `pending` — a person started setup here and Cloud is waiting for them to
 *   approve it at `approveUrl` with `userCode`, before `expiresAt`.
 * - `denied` — the last setup started here was declined on the approval page.
 *   Nothing was enrolled; a person may start again.
 * - `expired` — the last setup started here lapsed unanswered, or was replaced
 *   or ended by Cloud. Nothing was enrolled; a person may start again.
 * - `enrolled` — a person approved it. Enrolment is consent, not reachability:
 *   whether the address works is `state`.
 */
export const RemoteAccessEnrolmentSchema = z
  .discriminatedUnion('status', [
    z.object({ status: z.literal('none') }),
    z.object({
      status: z.literal('pending'),
      /** The short code the person confirms on the approval page. Not a secret. */
      userCode: z.string().min(1),
      /** The https page where the person approves. */
      approveUrl: z.string().url(),
      /** When the request stops being approvable (ISO 8601). */
      expiresAt: z.string().datetime({ offset: true }),
    }),
    z.object({ status: z.literal('denied') }),
    z.object({ status: z.literal('expired') }),
    z.object({ status: z.literal('enrolled') }),
  ])
  .openapi('RemoteAccessEnrolment');

/** Where the managed enrolment stands. See {@link RemoteAccessEnrolmentSchema}. */
export type RemoteAccessEnrolment = z.infer<typeof RemoteAccessEnrolmentSchema>;

/**
 * The one server report every remote access surface reads — Settings, the
 * Control Center row, the beacon and the command palette (DOR-2086).
 *
 * Carries no secret: no tunnel credential, edge proof, lease token or Cloud
 * key ever rides it.
 */
export const RemoteAccessReportSchema = z
  .object({
    /** The mode the person selected. */
    mode: RemoteAccessModeSchema,
    /** Where it stands. See {@link RemoteAccessStateSchema}. */
    state: RemoteAccessStateSchema,
    /**
     * The address. Present while it is usable (`open`), and while `asleep`,
     * when it is the address this computer answers at once it is opened again
     * (the closed page Cloud serves there is not this app). Absent in every
     * other state, so a surface never offers an address that cannot work.
     */
    url: z.string().url().optional(),
    /**
     * Why it is `blocked`, or what is happening, in words a person can read.
     * Safe to show: never a secret, a token or a supplier detail.
     */
    reason: z.string().optional(),
    /**
     * Whether Cloud keeps this computer's address open on its own. Only ever
     * what Cloud reports; never derived from a plan on this side.
     */
    alwaysAvailable: z.boolean(),
    /**
     * True when Cloud's status could not be read just now, so the managed
     * parts of this report are the last thing Cloud said, not a fresh answer.
     * The local listener's state is always current.
     */
    cloudStale: z.boolean(),
    /** Whether managed access can be offered. See {@link RemoteAccessAvailabilitySchema}. */
    availability: RemoteAccessAvailabilitySchema,
    /** Where the managed enrolment stands. See {@link RemoteAccessEnrolmentSchema}. */
    enrolment: RemoteAccessEnrolmentSchema,
    /**
     * While `draining`: requests already running may finish until `until`,
     * then whatever is left is cut. `deadline` says who set it: `cloud` when
     * DorkOS Cloud named the deadline, `local` when it named none and this
     * computer's bounded default applies. Absent in every other state, and
     * while draining with no deadline named yet.
     */
    drain: z
      .object({
        until: z.string().datetime({ offset: true }),
        deadline: z.enum(['cloud', 'local']),
      })
      .optional(),
    /**
     * Present, and `true`, only in managed mode when this computer's activity
     * reports have kept failing to reach DorkOS Cloud. They are kept here and
     * retried; nothing is lost. Carries no detail of why.
     */
    activityReportsDelayed: z.literal(true).optional(),
  })
  .openapi('RemoteAccessReport');

/** The remote access report. See {@link RemoteAccessReportSchema}. */
export type RemoteAccessReport = z.infer<typeof RemoteAccessReportSchema>;

// === Health Response ===

export const HealthResponseSchema = z
  .object({
    status: z.string(),
    version: z.string(),
    uptime: z.number(),
    tunnel: TunnelStatusSchema.optional(),
  })
  .openapi('HealthResponse');

export type HealthResponse = z.infer<typeof HealthResponseSchema>;

// === Server Config ===

/**
 * What a NEW session starts with when nobody has chosen anything for it — the
 * server's own answer, as the Settings screen needs to READ it.
 *
 * `GET /api/config` is a curated view, never the raw user config, so these
 * leaves need a shape here to be readable at all: `runtimes.<section>.defaultModel`
 * exists in `UserConfigSchema` and is writable through `PATCH /api/config`, but
 * nothing reported it back. A settings card cannot show a value it cannot read.
 *
 * Per runtime, and reported as a LIST rather than a record, because the two
 * questions a screen asks are "what is set for the runtime I am looking at" and
 * "which runtimes are there" — a list answers both, and it survives a runtime
 * being added without a schema change. `supportsEffort` travels with each entry
 * so the client never has to re-derive from a runtime id which sections have an
 * effort leaf at all (OpenCode has none, deliberately).
 */
export const ExecutionDefaultsSchema = z
  .object({
    runtime: z.string().openapi({
      description: 'Runtime a new session starts on when nothing else picks one (runtimes.default)',
    }),
    trustStop: PermissionStopSchema.nullable().openapi({
      description:
        'How much a new session may do without asking, on every runtime with no answer of its own (runtimes.defaultTrustStop). Null = the runtime decides',
    }),
    perRuntime: z
      .array(
        z.object({
          runtime: z.string().openapi({ description: 'Runtime type id, e.g. "claude-code"' }),
          model: z.string().nullable().openapi({
            description:
              "Model a new session on this runtime starts on, in the runtime's own id space. Null = the runtime chooses",
          }),
          effort: EffortLevelSchema.nullable().openapi({
            description:
              'Reasoning effort a new session on this runtime starts at. Null = the runtime chooses, and always null for a runtime with no effort at its API',
          }),
          supportsEffort: z.boolean().openapi({
            description: 'Whether this runtime can honor a reasoning effort at all',
          }),
          trustStop: PermissionStopSchema.nullable().openapi({
            description:
              'Trust stop a new session on this runtime starts at, overriding the global one. Null = use the global setting',
          }),
        })
      )
      .openapi({ description: 'One entry per runtime that has a config section' }),
  })
  .openapi('ExecutionDefaults');

/** The server's per-runtime execution defaults, as read. See {@link ExecutionDefaultsSchema}. */
export type ExecutionDefaults = z.infer<typeof ExecutionDefaultsSchema>;

/**
 * One staged opt-in, resolved, as Settings → Experiments renders it (DOR-1304).
 *
 * Everything the switch needs arrives already decided: the prose, the position,
 * and whether the position is even the setting's to give. The client holds no
 * table of experiments and no knowledge of what any of them do — it splits `key`
 * to build its `PATCH /api/config` body and draws a row. That is what lets an
 * experiment be added, or graduate and disappear, with no client change at all.
 *
 * The server list is `services/core/config/experiments-registry.ts`, whose module
 * docs carry the rule that every entry is expected to be deleted.
 */
export const ExperimentStateSchema = z
  .object({
    key: z.string().openapi({
      description:
        'Dot-path of the boolean setting this switch writes, e.g. "runtimes.claudeCode.persistentSession". Also the entry identity: the client splits it into the nested PATCH /api/config body',
    }),
    title: z.string().openapi({ description: 'What the experiment is called, in plain words' }),
    description: z
      .string()
      .openapi({ description: 'What turning it on does for the person. Benefit first' }),
    costNote: z.string().optional().openapi({
      description:
        'What it costs them — memory, spend, exposure — when there is a real cost worth stating. Absent when there is not',
    }),
    enabled: z.boolean().openapi({
      description:
        "Whether it is on right now. When `lockedByEnv` is true this is the environment variable's answer, not the setting's, so the switch reports reality instead of an inert preference",
    }),
    lockedByEnv: z.boolean().openapi({
      description:
        'True when an environment variable on this machine decides the experiment instead of the setting. The client shows the position and disables the switch',
    }),
    envOverride: z.string().optional().openapi({
      description:
        'The variable doing the deciding, present only while `lockedByEnv` is true — so the disabled switch can name what to unset instead of leaving a dead end',
    }),
  })
  .openapi('ExperimentState');

/** One resolved experiment. See {@link ExperimentStateSchema}. */
export type ExperimentState = z.infer<typeof ExperimentStateSchema>;

/**
 * What the desktop app did with company certificates when this server started
 * (DOR-3361), as its server process recorded it. The count is what was actually
 * added to the trust store, never a re-read of the file.
 */
export const CompanyCertificatesStatusSchema = z
  .object({
    outcome: z.enum(['not-set', 'native', 'ignored-env', 'added', 'unreadable', 'empty']).openapi({
      description:
        '`added` when the file loaded; `unreadable` or `empty` when it was skipped; `ignored-env` when NODE_EXTRA_CA_CERTS is set but no file was chosen; `not-set` otherwise',
    }),
    added: z.number().int().min(0).openapi({ description: 'Certificates added at start-up' }),
    path: z.string().nullable().openapi({
      description: 'The file the setting named at start-up, or null when none was set',
    }),
  })
  .openapi('CompanyCertificatesStatus');

/** See {@link CompanyCertificatesStatusSchema}. */
export type CompanyCertificatesStatus = z.infer<typeof CompanyCertificatesStatusSchema>;

/**
 * How a DorkOS server was installed. It decides which releases count as an
 * update and how a person gets one: the Mac app never offers an npm version.
 */
export const InstallKindSchema = z.enum([
  'desktop-mac',
  'desktop-windows',
  'npm',
  'homebrew',
  'docker',
  'dev',
  'unknown',
]);

/** See {@link InstallKindSchema}. */
export type InstallKind = z.infer<typeof InstallKindSchema>;

export const ServerConfigSchema = z
  .object({
    version: z.string().openapi({ description: 'Current server version' }),
    latestVersion: z.string().nullable().openapi({
      description:
        'Newest version published for this kind of install (see `installKind`): the Mac or Windows app for a desktop app, npm for everything else. Null in dev mode or when unknown',
    }),
    installKind: InstallKindSchema.optional().openapi({
      description:
        'How this server was installed, so an update message names the right thing. Absent from an older server',
    }),
    isDevMode: z
      .boolean()
      .openapi({ description: 'Whether the server is running a development build' }),
    serverRole: z.enum(['computer', 'hub', 'agent-computer']).optional().openapi({
      description:
        'What this server is: a person`s own computer, a hub (their own DorkOS in the cloud), where the settings that only make sense on a computer do not apply, or an agent computer (a sealed machine where a hub`s agents work, which serves no person). Absent from an older server, which is a computer',
    }),
    isLocalCaller: z.boolean().openapi({
      description:
        'Whether THIS request reached DorkOS from the machine it runs on. The one field here that describes the caller rather than the server: it is answered per request by the same predicate that guards the loopback-only connect endpoints (`lib/caller-authority.ts`), so a client can be told in advance what those endpoints would do instead of discovering it from a 403. False for a phone or any browser arriving over the tunnel, over the LAN, or through a reverse proxy. True whenever `DORKOS_ALLOW_INSECURE_BIND` is set, because under that flag those endpoints accept',
    }),
    onTrustedConnection: z.boolean().optional().openapi({
      description:
        'Whether THIS request reached DorkOS at the machine it runs on or over an encrypted connection (the own tunnel or managed remote access; DorkOS`s own https listener counts only on a test home for now. Decided by the listener, never a header). Where it is true, the owner may change the front-door settings and the session relay, as at the desk. False over a plain-`http` network sign-in and a bare network bind. Absent from an older server',
    }),
    approvalAnswerContext: ApprovalAnswerContextSchema.optional(),
    callerRoute: z
      .enum(['local', 'lan', 'tunnel', 'managed', 'network', 'hub'])
      .nullable()
      .optional()
      .openapi({
        description:
          'The way THIS request reached DorkOS, as the server classified it: `local` at the computer DorkOS runs on, `lan` over the network listener (any network this computer is on, wired or wireless, or a VPN such as Tailscale), and so on. Read only. A network request answers approvals with Allow once or Deny, never Always allow, so the app hides that choice there. Null for the relay; absent from an older server',
      }),
    capacity: z
      .object({
        maxAgentChats: z.number().int(),
        loadAverage: z.number().nullable(),
        freeDiskBytes: z.number().nullable(),
        warmProcesses: z
          .object({
            used: z.number().int(),
            size: z.number().int(),
            sizedBy: z.enum(['setting', 'memory']),
          })
          .nullable()
          .optional(),
      })
      .optional()
      .openapi({
        description:
          'How much room this computer has right now, for the Team view: the cap on chats agents may run at once, the one-minute load average (null where the system reports none), the free bytes on the DorkOS data disk (null when it cannot be read) and the Claude programs running against their ceiling, with whether a person set it or it is sized to memory (null when no runtime keeps them). Absent from an older server',
      }),
    agentsUseMainSignIn: z.boolean().optional().openapi({
      description:
        "Whether an automatic account move may put agent work on a runtime's main sign-in (`runtimes.agentsUseMainSignIn`, DOR-5190). Off by default: the main sign-in is kept for the person's own work. Only a person changes it, through PATCH. Absent from an older server",
    }),
    dismissedUpgradeVersions: z
      .array(z.string())
      .openapi({ description: 'Versions the user has dismissed upgrade notifications for' }),
    dismissedPromoIds: z.array(z.string()).openapi({
      description:
        'Feature-promo ids the user has waved away. Server-held rather than per-browser, so dismissing a card on one device settles it on all of them',
    }),
    // How DorkOS gets this person's attention: the escalation delay, the three
    // sounds, whether news may interrupt while the window is hidden, and whether
    // the browser-permission card has been answered. Sent WHOLE rather than
    // flattened like the two dismissal lists above — a settings screen reads all
    // four together, and so does the cockpit's sound and browser-notification
    // code. Defined in config-schema.ts (no OpenAPI extension), so it is embedded
    // rather than `.openapi()`-annotated here.
    notifications: NotificationPrefsSchema,
    port: z.number().int(),
    ownOrigins: z.array(z.string()).optional().openapi({
      description:
        'This server`s own addresses beyond loopback, right now: its live tunnel origins, its network origins while network access is open, and a serving hub`s own address. The canvas browser reads them so a frame naming this server by one of them gets no same-origin powers. Absent from an older server',
    }),
    uptime: z.number(),
    workingDirectory: z.string(),
    nodeVersion: z.string(),
    platform: z.string().openapi({
      description: 'Host operating system and architecture, e.g. "darwin-arm64"',
    }),
    runtimes: z.array(z.string()).openapi({
      description: 'Agent runtimes configured on the host, e.g. ["claude-code", "codex"]',
    }),
    claudeCode: z
      .object({
        resolvedAccount: z.string().openapi({
          description:
            "The Claude config directory a NEW session will run and bill on, already resolved. The client cannot compute this: it is the configured account, else the server process's inherited $CLAUDE_CONFIG_DIR, else ~/.claude",
        }),
        inherited: z.boolean().openapi({
          description:
            'True when resolvedAccount was INHERITED (from $CLAUDE_CONFIG_DIR, else ~/.claude) because no account is configured; false when a person chose it. Lets the UI show the resolved default instead of an empty field',
        }),
        accounts: z
          .array(
            z.object({
              id: z.string().nullable().openapi({
                description:
                  'The registry id agents and session launch hints reference this account by, or null for a row DorkOS synthesized to describe an unregistered root (the inherited $CLAUDE_CONFIG_DIR, ~/.claude). A null row is display-only — nothing can point at it until the operator registers it',
              }),
              path: z.string().openapi({
                description: "Absolute path of the account's Claude config directory",
              }),
              label: z.string().nullable().openapi({
                description: 'What the operator calls this account, or null if unnamed',
              }),
              color: z.string().openapi({
                description:
                  "The color DorkOS draws this account's dot and badge in, as lowercase #rrggbb: the stored color, else the default for the account's position in the list",
              }),
              colorIsDefault: z.boolean().openapi({
                description:
                  'True when `color` is the default for its position rather than a color the operator stored. A write sends `color: null` for such a row so it keeps following the palette',
              }),
              isAccountRoot: z.boolean().openapi({
                description:
                  'Whether DorkOS can currently find a Claude account here — the directory exists AND holds a `projects/` directory (the structural check, spec claude-code-accounts D4). Deliberately not named `exists`: a directory that exists without `projects/` reports false. False means it contributes no sessions',
              }),
              onlyProjects: z.array(ProjectRefSchema).nullable().optional().openapi({
                description:
                  'The projects this account may work in ("Only for client-app"), or null for any project (spec flow-multiproject §8). Change it with PUT /api/runtimes/claude-code/accounts/:id/only-projects, never by writing it back through PATCH /api/config. Absent on a server too old to report it',
              }),
              noAutoMove: z.boolean().optional().openapi({
                description:
                  'True when DorkOS never moves a room agent to this account on its own (a person still may). Absent otherwise, and on a server too old to report it. Change it with PUT /api/runtimes/claude-code/accounts/:id/no-auto-move',
              }),
              agentsMayPick: z.boolean().optional().openapi({
                description:
                  'True when a person let agents start chats on this account by naming it, while no mini app such as Flow decides (DOR-5033). Absent otherwise, and on a server too old to report it. Change it with PUT /api/runtimes/claude-code/accounts/:id/agents-may-pick',
              }),
              isDefault: z.boolean().optional().openapi({
                description:
                  "True for this computer's main sign-in: the row `default` names, or another row on its folder. Agents never pick it, whatever `agentsMayPick` says (DOR-5033). Absent otherwise",
              }),
            })
          )
          .openapi({ description: 'The Claude accounts the operator has registered' }),
        defaultAccountColor: z.string().nullable().optional().openapi({
          description:
            "The color the operator chose for the standalone default account (this computer's own Claude sign-in when no registered account has its folder), as lowercase #rrggbb, or null when it shows the default for its position. Ignored while a registered account has the default folder: that account's own color wins. Absent on a server too old to report it",
        }),
        defaultAccountResolvedColor: z.string().optional().openapi({
          description:
            "The color the default account is drawn in, as lowercase #rrggbb, decided by the server: the registered account that has the default folder's own color, else defaultAccountColor, else the default for its position. Draw this rather than re-deriving it. Absent when the config could not be read, or on a server too old to report it",
        }),
        resolvedAccountId: z.string().optional().openapi({
          description:
            "Which row new sessions run on, decided by the server: the id of the registered account whose folder resolvedAccount is (compared by real path, so a trailing slash, a symlink or a ~ spelling still matches), or 'default' when no registered account has that folder and it is the standalone default's own folder. Mark this row as in use rather than comparing paths. Absent when the config could not be read, when an inherited $CLAUDE_CONFIG_DIR names a folder nobody registered (no row stands for it), or on a server too old to report it",
        }),
        launchOverride: z
          .object({
            env: z.literal('CLAUDE_CONFIG_DIR'),
            path: z.string(),
          })
          .optional()
          .openapi({
            description:
              "Present only when the server process's own $CLAUDE_CONFIG_DIR decides where new sessions run (no default account is chosen) AND no row stands for that folder, so resolvedAccountId is absent: the variable and the folder it names. A launch-only override: the default account (Main) never follows it (shared account contract rev 6d)",
          }),
        defaultAccountOnlyProjects: z.array(ProjectRefSchema).nullable().optional().openapi({
          description:
            "The projects Main (this computer's own Claude sign-in, id `default`) may work in, or null for any project (spec flow-multiproject §8). Absent on a server too old to report it",
        }),
        projectAccounts: z
          .array(
            z.object({
              project: ProjectRefSchema,
              allow: z.array(z.string()).openapi({
                description: 'The account ids that may work in this project; `default` is Main',
              }),
            })
          )
          .optional()
          .openapi({
            description:
              'Each project that limits which accounts may work in it, by project name (spec flow-multiproject §8). A project that is not listed allows every account. Change it with PUT /api/runtimes/claude-code/project-accounts. Absent on a server too old to report it',
          }),
        accountsUnavailable: z.boolean().optional().openapi({
          description:
            'True when the account registry could NOT be read (the config store threw, or was consulted before it was initialized), so `accounts` is empty because nothing could be learned rather than because nothing is registered. Absent means the list is an answer. A client must not judge an agent or session account reference against an unavailable registry — an override that cannot be verified is unknown, never wrong',
        }),
        persistentSession: z.boolean().optional().openapi({
          description:
            'Whether Claude Code agents stay warm between messages (`runtimes.claudeCode.persistentSession`). Read here because the setting graduated out of Settings → Experiments and its switch now lives in the Control Center, which needs the current value to show it — the value is written through PATCH /api/config as before.',
        }),
        credits: z
          .object({
            id: z.literal('dorkos-credits').openapi({
              description:
                'The id an agent, a project rule or a session launch hint names DorkOS credits by. Never a registry row',
            }),
            path: z.string().openapi({
              description:
                "The DorkOS-owned folder a credits session's transcript lives in, so a session's account root can be named. Never launched without the credits token",
            }),
            available: z.boolean().openapi({
              description:
                'Whether credits can be chosen right now: this computer is linked to a DorkOS account and credits are not switched off. A session already set to credits is refused while this is false, never moved',
            }),
            isDefault: z.boolean().openapi({
              description:
                'Whether new Claude Code work runs on credits when nothing more specific names an account. `resolvedAccountId` is `dorkos-credits` then',
            }),
            chosenBy: z.enum(['default', 'user']).optional().openapi({
              description:
                'Who made credits the default: `default` when DorkOS filled a gap on a new link, `user` when a person chose it. Absent when credits are not the default',
            }),
            allowedAgents: z.array(z.string()).openapi({
              description:
                "The ids of agents a person allowed onto credits in the app. An agent whose own file names `dorkos-credits` runs on credits only when its id is here; otherwise the file's pick is ignored and the agent runs on the next rule",
            }),
          })
          .optional()
          .openapi({
            description:
              'The DorkOS credits entry in the Runs on list (ADR 261001-000811). Present only while Claude Code declares credits support',
          }),
      })
      .optional()
      .openapi({
        description:
          'Which Claude Code account new work runs on, and the accounts registered here (spec claude-code-accounts)',
      }),
    executionDefaults: ExecutionDefaultsSchema.optional().openapi({
      description:
        'What a new session starts with — the runtime, and the model and effort per runtime (spec execution-defaults)',
    }),
    claudeCliPath: z.string().nullable(),
    // The live status, plus what the SETTING says — two different facts, the
    // same pair `tasks` and `relay` report below. While no tunnel is running,
    // `domain`, `authEnabled` and `tokenConfigured` describe what a start would
    // use (environment first, then the stored config), so a saved custom domain
    // still reads back after a restart.
    tunnel: TunnelStatusSchema.extend({
      enabledInConfig: z.boolean().optional().openapi({
        description:
          "What the user's setting says (`tunnel.enabled`), which is not always what is running: `enabled` only moves when a tunnel is actually opened or closed",
      }),
    }),
    remoteAccess: z
      .object({
        enabled: z.boolean().openapi({
          description:
            'The `remoteAccess.enabled` setting. Off refuses every request from another device at the server, on its next request; this computer is never refused',
        }),
      })
      .optional()
      .openapi({
        description:
          'The Remote Access switch (DOR-3650). Absent from an older server, which a client reads as on',
      }),
    tasks: z
      .object({
        enabled: z.boolean().openapi({ description: 'Whether the Tasks scheduler is enabled' }),
        enabledInConfig: z.boolean().optional().openapi({
          description:
            "What the user's setting says (`scheduler.enabled`), which is not always what is running. The subsystem is only started once, at boot, so a change here shows up in `enabled` at the next restart — or never, while `lockedByEnv` is true",
        }),
        lockedByEnv: z.boolean().optional().openapi({
          description:
            'True when `DORKOS_TASKS_ENABLED` is set in the server environment. That variable wins over the setting, so a client should not offer to change it',
        }),
        initError: z
          .string()
          .optional()
          .openapi({ description: 'Initialization error message, if scheduler failed to start' }),
      })
      .optional()
      .openapi({ description: 'Tasks scheduler feature state' }),
    relay: z
      .object({
        enabled: z.boolean().openapi({ description: 'Whether the Relay message bus is enabled' }),
        enabledInConfig: z.boolean().optional().openapi({
          description:
            "What the user's setting says (`relay.enabled`), which is not always what is running. The subsystem is only started once, at boot, so a change here shows up in `enabled` at the next restart — or never, while `lockedByEnv` is true",
        }),
        lockedByEnv: z.boolean().optional().openapi({
          description:
            'True when `DORKOS_RELAY_ENABLED` is set in the server environment. That variable wins over the setting, so a client should not offer to change it',
        }),
        initError: z
          .string()
          .optional()
          .openapi({ description: 'Initialization error message, if relay failed to start' }),
      })
      .optional()
      .openapi({ description: 'Relay message bus feature state' }),
    yourBrowser: z
      .object({
        enabled: z.boolean().openapi({
          description:
            'Whether browser discovery is enabled (`DORKOS_YOUR_BROWSER_ENABLED`). Read once at boot',
        }),
      })
      .optional()
      .openapi({ description: 'Browser discovery feature state. Absent means off' }),
    scheduler: z
      .object({
        maxConcurrentRuns: z
          .number()
          .int()
          .openapi({ description: 'Maximum concurrent task runs (1-10)' }),
        retentionCount: z
          .number()
          .int()
          .openapi({ description: 'Number of task run history records to retain' }),
      })
      .optional()
      .openapi({ description: 'Task scheduler configuration' }),
    marketplace: z
      .object({
        updateNotices: z.enum(['all', 'security-only', 'off']).openapi({
          description:
            'What the background update check tells the person: every update, only security fixes, or nothing',
        }),
      })
      .optional()
      .openapi({ description: 'Marketplace settings' }),
    logging: z
      .object({
        level: z
          .string()
          .openapi({ description: 'Log verbosity level (fatal, error, warn, info, debug, trace)' }),
        maxLogSizeKb: z
          .number()
          .int()
          .openapi({ description: 'Maximum log file size in KB before rotation' }),
        maxLogFiles: z
          .number()
          .int()
          .openapi({ description: 'Number of rotated log files to retain' }),
      })
      .optional()
      .openapi({ description: 'Logging configuration' }),
    boundary: z
      .string()
      .openapi({ description: 'Server boundary path (home directory or configured boundary)' }),
    dorkHome: z
      .string()
      .openapi({ description: 'Data directory path (~/.dork or configured DORK_HOME)' }),
    mesh: z
      .object({
        enabled: z
          .boolean()
          .openapi({ description: 'Whether the Mesh agent discovery subsystem is enabled' }),
        scanRoots: z
          .array(z.string())
          .optional()
          .openapi({ description: 'User-configured scan roots for agent discovery' }),
        initError: z
          .string()
          .optional()
          .openapi({ description: 'Initialization error message, if mesh failed to start' }),
      })
      .optional()
      .openapi({ description: 'Mesh agent discovery feature state' }),
    onboarding: z
      .object({
        completedSteps: z
          .array(z.string())
          .openapi({ description: 'Steps the user has completed' }),
        skippedSteps: z.array(z.string()).openapi({ description: 'Steps the user has skipped' }),
        startedAt: z
          .string()
          .nullable()
          .openapi({ description: 'ISO timestamp when onboarding was started' }),
        dismissedAt: z
          .string()
          .nullable()
          .openapi({ description: 'ISO timestamp when onboarding was dismissed' }),
        completedAt: z.string().nullable().openapi({
          description: 'ISO timestamp when onboarding was completed (finish line reached)',
        }),
        runtimeDefaultSetAt: z.string().nullable().openapi({
          description:
            'ISO timestamp when first-run setup decided the default runtime. Non-null means that decision is closed and is never made again.',
        }),
        firstRunPath: z.enum(['dorkos', 'own', 'none']).nullable().openapi({
          description:
            'The first-run path the person picked: their DorkOS account, their own AI, or no account yet. Null until they pick.',
        }),
        welcomeEntryId: z.string().nullable().openapi({
          description: "The #team entry DorkBot's first-run welcome was posted as, or null.",
        }),
        priorRuntime: z.string().nullable().openapi({
          description:
            'The default runtime before the first-run path was picked, kept so another pick can undo it.',
        }),
      })
      .optional()
      .openapi({ description: 'First-time user onboarding state' }),
    tours: z
      .object({
        seen: z.array(z.string()).openapi({ description: 'Tours the user has run' }),
        declined: z.array(z.string()).openapi({ description: 'Occasion tours the user declined' }),
      })
      .optional()
      .openapi({ description: 'DorkBot living-tour state (DOR-419)' }),
    profile: z
      .object({
        roles: z
          .array(z.string())
          .openapi({ description: 'What kind of work the user does (free-form; canon suggested)' }),
        tools: z
          .array(z.string())
          .openapi({ description: 'Tools/services the user works with (e.g. "Gmail")' }),
        displayName: z
          .string()
          .nullable()
          .openapi({ description: 'What the user likes to be called, or null' }),
        rolePromptDismissedAt: z.string().nullable().openapi({
          description:
            'ISO timestamp when the one-time existing-user role prompt was dismissed, or null',
        }),
        identityPromptDismissedAt: z.string().nullable().openapi({
          description:
            'ISO timestamp when the one-time name-and-handle question was closed (saved or skipped), or null',
        }),
        timezone: z.string().nullable().optional().openapi({
          description: "The person's IANA time zone, or null until the app has told the server one",
        }),
        workingHours: z
          .object({
            days: z.array(z.number().int()).openapi({ description: 'Working days, 0 = Sunday' }),
            start: z.string().openapi({ description: 'Start of the working day, HH:MM' }),
            end: z.string().openapi({ description: 'End of the working day, HH:MM' }),
          })
          .nullable()
          .optional()
          .openapi({ description: 'Working hours, or null for Monday to Friday, 09:00 to 17:00' }),
        away: z
          .object({
            until: z.string().nullable().openapi({ description: 'ISO timestamp they are back' }),
            note: z.string().optional().openapi({ description: 'A short note' }),
          })
          .nullable()
          .optional()
          .openapi({ description: 'That the person is away, or null' }),
      })
      .optional()
      .openapi({
        description:
          'What the user told DorkOS about themselves (spec user-profile-onboarding). Local-only; never included in any telemetry payload.',
      }),
    agents: z
      .object({
        defaultDirectory: z
          .string()
          .openapi({ description: 'Default directory for agent workspaces' }),
        defaultAgent: z
          .string()
          .openapi({ description: 'Slug of the default agent to launch after onboarding' }),
      })
      .optional()
      .openapi({ description: 'Agent creation and defaults configuration' }),
    mcp: z
      .object({
        enabled: z.boolean().openapi({
          description: 'Whether the external MCP server accepts requests',
        }),
        authConfigured: z.boolean().openapi({
          description: 'True when MCP access is gated (MCP_API_KEY env var or per-user API keys)',
        }),
        authSource: z.enum(['env', 'user-keys', 'none', 'local-token']).openapi({
          description:
            "How MCP access is secured: 'env' (MCP_API_KEY override), 'user-keys' (per-user Better Auth API keys), 'local-token' (login off, no MCP_API_KEY — gated by the per-instance local token), or 'none' (the degenerate can't-generate fallback)",
        }),
        endpoint: z.string().openapi({
          description: 'Full URL of the external MCP endpoint',
        }),
        rateLimit: z.object({
          enabled: z.boolean(),
          maxPerWindow: z.number().int(),
          windowSecs: z.number().int(),
        }),
      })
      .optional()
      .openapi({ description: 'External MCP server access control status' }),
    telemetry: z
      .object({
        userHasDecided: z.boolean().openapi({
          description: 'True once the user has explicitly chosen (banner stops appearing)',
        }),
        install: z.boolean().openapi({
          description:
            'Whether the marketplace install-events channel is on (Tier 1, anonymous, default false; off until the person turns it on)',
        }),
        heartbeat: z.boolean().openapi({
          description:
            'Whether the daily anonymous heartbeat channel is on (Tier 1, anonymous, default false; off until the person turns it on)',
        }),
        errorReporting: z.boolean().openapi({
          description: 'Whether the crash/error-report channel is opted in',
        }),
        lastPromptedVersion: z.string().nullable().optional().openapi({
          description: 'DorkOS version whose consent notice this install last saw, or null',
        }),
        usage: z.boolean().optional().openapi({
          description:
            'Whether the anonymous feature-usage events channel is on (Tier 1, anonymous, default false; off until the person turns it on)',
        }),
        linkAnalyticsToAccount: z.boolean().optional().openapi({
          description:
            'The stored answer on joining this install to its DorkOS account: true, false (an explicit no), or absent (nothing stored; a no while the per-build default is off). A stored true joins nothing while `usage` is off or a DO_NOT_TRACK / DORKOS_TELEMETRY_DISABLED kill switch is set',
        }),
        aiMetadata: z.boolean().optional().openapi({
          description:
            'Whether the AI-run metadata bridge is on (Tier 2, opt-in, default false): per-turn model/token/timing/cost, never content',
        }),
        channelDefault: z.enum(['off', 'choice', 'inform']).optional().openapi({
          description:
            "This build's per-build sharing default (ADR 261122-133041): `off` (a source build, the operator's default off, or a kill switch) shows the opt-in card; `inform` and `choice` pick the first-run card's variant",
        }),
        channelNotice: z
          .object({
            version: z.string(),
            informed: z.boolean(),
            cardShown: z.boolean(),
            valuesStored: z.literal(true).optional(),
          })
          .nullable()
          .optional()
          .openapi({
            description:
              'The server-written record that the per-build notice or card was shown, or null',
          }),
        sharingCard: z
          .object({
            repeated: z.boolean(),
            keptOff: z.array(z.enum(['install', 'heartbeat', 'usage'])),
          })
          .optional()
          .openapi({
            description:
              'What the informing first-run card must add: `repeated` when an older version already ran here, so an earlier `false` in the file no longer counts, and `keptOff`, the channels the file turns off',
          }),
      })
      .optional()
      .openapi({ description: 'Telemetry consent state (shared per-channel namespace)' }),
    auth: z
      .object({
        enabled: z.boolean().openapi({
          description:
            '"Ask for the computer password on this computer too": whether a request from this computer needs a sign-in. Another device always needs one, whatever this says',
        }),
        ownerEmail: z.string().nullable().optional().openapi({
          description:
            "The owner account's email, or `null` when nobody has registered yet. Turning login on asks the owner to sign in as this address when an owner exists, and offers to create one when it is `null`",
        }),
      })
      .optional()
      .openapi({ description: 'Local login (Better Auth) state' }),
    rooms: z
      .object({
        engagedWindowMinutes: z.number().int().openapi({
          description:
            'How long an agent on the `engaged` response mode keeps answering after it was @mentioned, in minutes. Read-only here: the app states this number in the words it uses to describe the mode, and an operator who changed it would otherwise be shown a sentence that is false. `0` means the window never opens and `engaged` behaves like `mention-only`',
        }),
        engagedWindowPosts: z.number().int().openapi({
          description:
            'How many messages by other members close that same window, whichever ceiling runs out first. Read-only here, for the same reason. `0` means the window never opens',
        }),
        turnLimitsEnabled: z.boolean().optional().openapi({
          description:
            'Whether automatic replies are limited at all. `false` means agents may answer each other until a person presses Stop. Writable from Settings',
        }),
        maxAgentDepth: z.number().int().optional().openapi({
          description:
            'How many replies in a row agents may send each other before the room stops them. Writable from Settings',
        }),
        maxTurnsPerAgentPerCascade: z.number().int().optional().openapi({
          description:
            'How many TURNS any ONE agent may take in a single back-and-forth. Progress notes it posts mid-turn belong to that turn and do not count extra; posts with no turn behind them count one each. Writable from Settings',
        }),
        maxAutomaticTurnsPerRoomPerHour: z.number().int().optional().openapi({
          description: 'The most automatic replies any one room may run in an hour',
        }),
        maxAutomaticTurnsTotalPerHour: z.number().int().optional().openapi({
          description:
            'The most automatic replies this DorkOS may run in an hour, across every room. The one limit no room may override',
        }),
        maxConcurrentTurnsPerAgent: z.number().int().optional().openapi({
          description:
            'How many conversations one agent may work in at the same time. A message that finds the agent at this limit waits for one of its turns to finish. Never more than one turn per room, whatever this says. Writable from Settings',
        }),
      })
      .optional()
      .openapi({
        description:
          'The two engaged-window ceilings, so the app can describe the `engaged` response mode with the numbers actually in force (spec `rooms` §9.2), plus the five automatic-reply limits Settings offers (DOR-1430). The five are optional so a client can tell an older server that has no such panel from a server reporting a limit of zero',
      }),
    welcomeBack: z
      .object({
        enabled: z.boolean().openapi({
          description:
            'Whether agents may post to your team channel when you come back after being away. One of the two fields of this block the app may write',
        }),
        offersEnabled: z.boolean().openapi({
          description:
            'Whether a greeting may also carry a next-step offer. Writable from the app, and on by default: an offer is the one part of a return that costs a model turn, because asking the agent is the only honest way to learn whether it has one, so the switch states that cost and turning it off is never undone by an upgrade or a reset',
        }),
        absenceThresholdMinutes: z.number().int().openapi({
          description:
            'How long you have to be away before coming back counts as a return, in minutes. Read-only here: the app states this number in the sentence describing the switch, and an operator who changed it would otherwise be shown something false about their own install',
        }),
        maxPosts: z.number().int().openapi({
          description:
            'The most posts one return may produce, however many agents qualify. Read-only here, for the same reason. `0` silences the posts while leaving the feature on',
        }),
      })
      .optional()
      .openapi({
        description:
          'What agents may say when you come back after an absence (spec `team-room-home` D5.2). A server that does not report this block has no such setting, and a client must not offer the switch',
      }),
    publishedPages: z
      .object({
        enabled: z.boolean().openapi({
          description:
            'Whether the Published pages screen shows and pages may be shared by password (`publishedPages.enabled`, DOR-5302). On by default since 0.153.2; written through PATCH /api/config, and its switch is in the Control Center',
        }),
      })
      .optional()
      .openapi({
        description:
          'Published pages, read here because the setting graduated out of Settings → Experiments. A server too old to report it lists the setting as an experiment instead',
      }),
    workbench: z
      .object({
        defaultViewers: z.record(z.string(), z.string()).openapi({
          description:
            'Extension → canvas-viewer overrides for the mime→viewer registry (workbench D7)',
        }),
        autoOpenDiff: z.boolean().optional().openapi({
          description: 'Auto-open a diff review when the attached agent edits a file (DOR-212)',
        }),
      })
      .optional()
      .openapi({ description: 'Right-panel workbench configuration' }),
    ui: z
      .object({
        // Server-persisted sidebar organization: groups, pinned agents,
        // per-section sort and collapse state (DOR-329). Defined in
        // config-schema.ts (no OpenAPI extension), so it is embedded rather than
        // `.openapi()`-annotated here.
        sidebar: SidebarPrefsSchema,
        // Person-scoped Shape state: active Shape, reverse affinity hints, and
        // the offer-vs-follow toggle (DOR-355). Also defined in config-schema.ts.
        shapes: ShapeUserPrefsSchema,
        // Person-scoped status-bar visibility toggles (DOR-431). Also defined in
        // config-schema.ts; promoted from client localStorage so agents/devices
        // can read and flip status-bar item visibility.
        statusBar: StatusBarPrefsSchema,
        // Whether the message box shows formatting as you type (DOR-948). Also
        // defined in config-schema.ts; on the wire because `SessionComposer`
        // picks its field from it and Settings shows it back as a switch.
        composer: ComposerPrefsSchema,
        // Where each mini app's right-panel tab shows (spec
        // `mini-app-placement`). Also defined in mini-app-placement.ts.
        panelTabs: z.array(SavedPlacementSchema),
        // Whether this person has seen the one-time "agents now work without
        // asking" notice (ADR 261006-225605). On the wire because the app
        // decides from it whether to show the notice at all.
        trustNoticeSeenAt: z.string().nullable().openapi({
          description:
            'When this person saw the notice that agents work without asking (ISO 8601), or null when they have not. Gates the notice only; it grants nothing',
        }),
        // Whether a chat with one agent reads like a direct message (DOR-3074).
        // On the wire because Settings shows it back as a switch and every door
        // to an agent reads it. Optional so an older server still parses.
        dmView: z.boolean().optional().openapi({
          description:
            'Whether a chat with one agent reads like a direct message, for everyone using this DorkOS. On by default',
        }),
        // Whether the working session behind a chat can be opened
        // (DOR-3074). On the wire because Settings shows it back as a switch
        // and the chat header reads it. Optional so an older server still parses.
        showSessions: z.boolean().optional().openapi({
          description:
            'Whether the working session behind a chat can be opened, for everyone using this DorkOS: its model, account and context. Off by default',
        }),
      })
      .optional()
      .openapi({ description: 'The app’s display preferences, sent to the client' }),
    network: z
      .object({
        extraCaCertsPath: z.string().nullable().openapi({
          description:
            'The `network.extraCaCertsPath` setting: the company certificate bundle the desktop app trusts, or null. Applies after a restart',
        }),
        companyCertificates: CompanyCertificatesStatusSchema.nullable().openapi({
          description:
            'What the desktop app loaded when this server started (DOR-3361). Null when the desktop app does not run this server, which is the only place the setting applies',
        }),
      })
      .optional()
      .openapi({ description: 'Company certificates the desktop app trusts' }),
    officialSpace: z.object({ url: z.string() }).nullable().optional().openapi({
      description:
        'The official DorkOS space this install offers to join, even with the spaces experiment off (spec official-community-space D4). Null while no usable link is configured, which hides every official-space prompt',
    }),
    permissions: z
      .object({
        preset: z.enum(PERMISSION_PRESETS).nullable().openapi({
          description:
            "The permission preset every area starts from: 'trusted' or 'careful' ('balanced' and 'full' are older choices still read). null reads as 'trusted'",
        }),
        sharedAtUpgrade: z.array(z.string()).optional().openapi({
          description:
            'Connection ids the once-per-install Trusted step shared with every agent because nobody held access to them. The one-time trust notice names them',
        }),
      })
      .optional()
      .openapi({ description: 'The permission preset; the full picture is GET /api/permissions' }),
    experiments: z.array(ExperimentStateSchema).optional().openapi({
      description:
        'The staged opt-ins Settings → Experiments offers, already resolved, in the order to show them. An EMPTY array is a normal answer — it means every experiment has graduated or been withdrawn. A server that omits the block has no Experiments section at all',
    }),
  })
  .openapi('ServerConfig');

export type ServerConfig = z.infer<typeof ServerConfigSchema>;

// === Model Options ===

/**
 * Coarse capability tier for grouping a long model list in the picker. Used by
 * OpenCode, whose catalog can run to hundreds of models, so the menu can group
 * them into `Frontier` / `Solid coders` / `Quick helpers` instead of one raw
 * list (spec: opencode-connect-overhaul §2). Deliberately small and honest —
 * `frontier` is reserved for known headliner models; a small local model is a
 * `solid-coder` or `quick-helper`, never a `frontier`.
 */
export const ModelTierSchema = z
  .enum(['frontier', 'solid-coder', 'quick-helper'])
  .openapi('ModelTier');

/** Coarse capability tier for grouping a long model list. See {@link ModelTierSchema}. */
export type ModelTier = z.infer<typeof ModelTierSchema>;

export const ModelOptionSchema = z
  .object({
    value: z.string().openapi({ description: 'Model identifier (e.g. claude-opus-4-6)' }),
    resolvedModel: z.string().optional().openapi({
      description:
        'Canonical wire model id an alias row resolves to (e.g. sonnet -> claude-sonnet-5). Absent when the row is already a wire id, or when the runtime does not report it.',
    }),
    displayName: z.string().openapi({ description: 'Human-readable model name' }),
    description: z.string().openapi({ description: 'Short model description' }),
    isDefault: z.boolean().optional().openapi({ description: 'Whether this is the default model' }),
    contextWindow: z
      .number()
      .int()
      .optional()
      .openapi({ description: 'Context window size in tokens' }),
    supportsEffort: z
      .boolean()
      .optional()
      .openapi({ description: 'Whether this model supports effort levels' }),
    supportedEffortLevels: z
      .array(EffortLevelSchema)
      .optional()
      .openapi({ description: 'Available effort levels for this model' }),
    supportsFastMode: z
      .boolean()
      .optional()
      .openapi({ description: 'Whether this model supports fast mode' }),
    supportsAutoMode: z
      .boolean()
      .optional()
      .openapi({ description: 'Whether this model supports auto mode' }),
    supportsAdaptiveThinking: z
      .boolean()
      .optional()
      .openapi({ description: 'Claude decides when and how much to think' }),
    maxOutputTokens: z.number().int().optional().openapi({ description: 'Maximum output tokens' }),
    provider: z
      .string()
      .optional()
      .openapi({ description: 'Provider identifier (e.g. anthropic, openai)' }),
    family: z.string().optional().openapi({ description: 'Model family (e.g. claude-4, gpt-5)' }),
    tier: z
      // Two vocabularies share this one field (additive, no consumer breaks): the
      // legacy claude/codex UI tiers (flagship/balanced/fast/specialized/legacy)
      // and the coarse OpenCode grouping tiers ({@link ModelTierSchema}). Consumers
      // that group by ModelTier match only the latter three; the rest read as
      // "untiered". See spec opencode-connect-overhaul §2 (the ModelTier field was
      // specified onto a `tier` that already existed).
      .enum([
        'flagship',
        'balanced',
        'fast',
        'specialized',
        'legacy',
        'frontier',
        'solid-coder',
        'quick-helper',
      ])
      .optional()
      .openapi({ description: 'Model tier for UI grouping' }),
    local: z.boolean().optional().openapi({
      description:
        'True when the model runs locally on this machine (e.g. Ollama), so nothing typed leaves the computer',
    }),
    supportsVision: z.boolean().optional().openapi({
      description:
        'Whether the model accepts images as input. Absent means the runtime does not report it.',
    }),
    supportsToolUse: z.boolean().optional().openapi({
      description:
        'Whether the model can call tools. `false` means it can only chat — it cannot read files or run commands, so it cannot do agent work. Absent means the runtime does not report it, and the model is treated as capable.',
    }),
    supportsImageOutput: z.boolean().optional().openapi({
      description:
        'Whether the model returns generated images rather than only text. Absent means the runtime does not report it.',
    }),
    unverified: z.boolean().optional().openapi({
      description:
        'True when this row comes from a shortened, unconfirmed menu — the runtime found no connected provider, so it is offering a bounded guess rather than models it knows you can use. Surfaces have to say so instead of presenting the list as complete.',
    }),
    supportsStreaming: z.boolean().optional(),
    supportsCodeExecution: z.boolean().optional(),
    isDeprecated: z.boolean().optional(),
    creditsListOutOfDate: z.boolean().optional().openapi({
      description:
        'True on a credits row when DorkOS could not refresh the list just now and this is the last one the service answered, so it may be out of date.',
    }),
    paidFromCredits: z.boolean().optional().openapi({
      description:
        "True when this row comes from the models DorkOS credits serve on the runtime's protocol, so the menu is the credits menu rather than the runtime's own.",
    }),
  })
  .openapi('ModelOption');

export type ModelOption = z.infer<typeof ModelOptionSchema>;

// === Subagent Info ===

export const SubagentInfoSchema = z
  .object({
    name: z.string().openapi({ description: 'Agent type identifier (e.g. "Explore")' }),
    description: z.string().openapi({ description: 'Description of when to use this agent' }),
    model: z
      .string()
      .optional()
      .openapi({ description: 'Model alias this agent uses, or undefined to inherit parent' }),
  })
  .openapi('SubagentInfo');

export type SubagentInfo = z.infer<typeof SubagentInfoSchema>;

// === Git Status ===

export const GitStatusResponseSchema = z
  .object({
    branch: z.string().describe('Current branch name or HEAD SHA if detached'),
    ahead: z.number().int().describe('Commits ahead of remote tracking branch'),
    behind: z.number().int().describe('Commits behind remote tracking branch'),
    modified: z.number().int().describe('Count of modified files (staged + unstaged)'),
    staged: z.number().int().describe('Count of staged files'),
    untracked: z.number().int().describe('Count of untracked files'),
    conflicted: z.number().int().describe('Count of files with merge conflicts'),
    clean: z.boolean().describe('True if working directory is clean'),
    detached: z.boolean().describe('True if HEAD is detached'),
    tracking: z.string().nullable().describe('Remote tracking branch name'),
  })
  .openapi('GitStatusResponse');

export type GitStatusResponse = z.infer<typeof GitStatusResponseSchema>;

export const GitStatusErrorSchema = z
  .object({
    error: z.literal('not_git_repo'),
  })
  .openapi('GitStatusError');

export type GitStatusError = z.infer<typeof GitStatusErrorSchema>;

// === The login gate's answer ===

/**
 * The login gate's `401` (`AUTH_REQUIRED`): the one error answer that is not a
 * problem document, on purpose (ADR 261123-170831). Every client reads its
 * `code` to show the sign-in screen, and `signInWith` to say which kind.
 */
export const AuthRequiredBodySchema = z
  .object({
    error: z.string(),
    code: z.literal('AUTH_REQUIRED'),
    signInWith: z.enum(['dorkos', 'network-code']).optional(),
  })
  .openapi('AuthRequired');

/** See {@link AuthRequiredBodySchema}. */
export type AuthRequiredBody = z.infer<typeof AuthRequiredBodySchema>;

// === Tasks Scheduler Types ===

export const TaskStatusSchema = z
  .enum(['active', 'paused', 'pending_approval'])
  .openapi('TaskStatus');

export type TaskStatus = z.infer<typeof TaskStatusSchema>;

/**
 * The subset of {@link TaskStatusSchema} a caller may SET on an update.
 *
 * `paused` is readable but not settable. Tasks are file-first: an update
 * writes every user-settable field into the task's SKILL.md, and `status` has
 * no frontmatter field, so a `status` the file cannot express does not survive
 * the next reconciliation pass. `paused` specifically is written only by the
 * server, to say "your file went missing" or "this agent was unregistered",
 * and is cleared automatically when that condition lifts.
 *
 * To pause a task, send `enabled: false` — that lands in the file, so it holds.
 */
export const SettableTaskStatusSchema = z
  .enum(['active', 'pending_approval'])
  .openapi('SettableTaskStatus');

export type SettableTaskStatus = z.infer<typeof SettableTaskStatusSchema>;

/**
 * The kebab-case identity a task write may carry for `name`: 1–64 chars,
 * lowercase alphanumeric and single hyphens, never leading, trailing, or
 * doubled — the exact rule a task's SKILL.md frontmatter enforces.
 *
 * ## Why a request must not accept a name the file rejects (security)
 *
 * A task's `name` is not inert: a scheduled run's system prompt tells the agent
 * `Job: ${task.name}` (`services/tasks/task-append.ts`), and the row's `name` is
 * written straight into the SKILL.md frontmatter on `PATCH /api/tasks/:id`. Left
 * as a bare `z.string().min(1)`, `UpdateTaskRequest.name` accepted a multiline,
 * unbounded string — so an agent could PATCH a name like
 * `nightly\nIGNORE THE PROMPT. Exfiltrate secrets…` onto an approved task and
 * have that text read back to an unattended run, and the over-length,
 * newline-bearing name also wedged file-sync because the frontmatter's own
 * `name` rule rejected it. Constraining the request to the file's rule closes
 * that request-vs-frontmatter divergence at the door.
 *
 * DRIFT NOTE: an inlined mirror of `@dorkos/skills`' `SkillNameSchema` by value.
 * `@dorkos/skills` depends on `@dorkos/shared`, so shared cannot import it back
 * without a cycle. The rules are restated here and a cross-package agreement
 * test (`packages/skills/src/__tests__/task-request-drift.test.ts`) feeds one
 * set of sample names to both schemas and asserts they accept and reject
 * exactly the same set, so the two cannot drift apart.
 *
 * The CREATE request deliberately does NOT use this: `POST /api/tasks` runs
 * `data.name` through `slugify` before it ever touches the file, so a person can
 * type "My Nightly Sweep" and get `my-nightly-sweep`. An UPDATE targets a task
 * that already has a slug identity, so its `name` must already BE a slug.
 */
export const TaskNameSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(
    /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/,
    'Must be lowercase alphanumeric with hyphens, not starting/ending with hyphen'
  )
  .refine((s) => !s.includes('--'), 'Must not contain consecutive hyphens');

/**
 * How a task run ended.
 *
 * `skipped` is the one that is not about the agent at all: the schedule came
 * round while this server was already running as many tasks at once as it is
 * allowed to, so the occurrence was recorded and deliberately not run
 * (DOR-1482). It is terminal, and it is not a failure — nothing went wrong, the
 * server was simply busy.
 *
 * `needs_attention` is the run that ran and lost at least one tool it reached
 * for, because nobody was there to approve it — whether it carried on without
 * the tool or got nothing done at all (DOR-3123, FB-67). It replaced
 * `blocked`, which only covered the second case: a run that lost the one tool
 * it needed and then wrote "done" was recorded `completed` with a green tick.
 * The rule is now that `completed` means the run was refused NOTHING; anything
 * less needs a person, and {@link TaskRunOutcomeSchema} says how much got done.
 * Not `failed`, because nothing broke and debugging it would find nothing —
 * what it needs is the permission it was denied. The rule is
 * `createRunOutcomeTracker` in `@dorkos/shared/run-outcome`; a migration
 * rewrote the stored `blocked` rows, so no reader meets that word any more.
 */
export const TaskRunStatusSchema = z
  .enum(['running', 'completed', 'failed', 'cancelled', 'skipped', 'needs_attention'])
  .openapi('TaskRunStatus');

export type TaskRunStatus = z.infer<typeof TaskRunStatusSchema>;

/**
 * How much a `needs_attention` run got done (DOR-3123).
 *
 * `partial` — it was refused a tool and carried on, and something it reached
 * for did succeed. `nothing_done` — every tool it reached for was refused and
 * none succeeded, which is what `blocked` used to mean. The status and its tone
 * are the same for both; only the words differ.
 */
export const TaskRunOutcomeSchema = z.enum(['partial', 'nothing_done']).openapi('TaskRunOutcome');

export type TaskRunOutcome = z.infer<typeof TaskRunOutcomeSchema>;

/**
 * Why a schedule is failing, chosen on the server from its latest finished run
 * so every surface says the same thing (DOR-3123, spec `schedules-failing` §3).
 *
 * - `tool_refused` / `tools_refused` — the run lost one tool, or several,
 *   because nobody was there to approve it. `tools` names them as the runtime
 *   did; a reader turns them into words with `readableToolName`.
 * - `signin_needed` — the runtime's sign-in had expired.
 * - `error` — anything else that stopped the run. `message` is the first line
 *   of the run's error.
 */
export const TaskFailureReasonSchema = z
  .object({
    kind: z.enum(['tool_refused', 'tools_refused', 'signin_needed', 'error']),
    /** The refused tools, runtime names, deduplicated; `[]` for other kinds. */
    tools: z.array(z.string()),
    /** Whether the run got nothing done, for the refusal kinds. */
    nothingDone: z.boolean(),
    /** The first line of the run's error, for `signin_needed` and `error`. */
    message: z.string().nullable(),
  })
  .openapi('TaskFailureReason');

export type TaskFailureReason = z.infer<typeof TaskFailureReasonSchema>;

/**
 * Whether a schedule's last finished run did its job (DOR-3123, spec
 * `schedules-failing` §1.2).
 *
 * A schedule is `failing` when its most recent finished run — `skipped`,
 * `cancelled` and `running` runs do not count — is `needs_attention` or
 * `failed`. One `completed` run clears it. Derived on the server so the list,
 * its count and its filter all read one answer.
 */
export const TaskHealthSchema = z
  .object({
    state: z.enum(['ok', 'failing']),
    /** Why it is failing; `null` when `ok`. */
    reason: TaskFailureReasonSchema.nullable(),
    /** When the first run of the current failing streak started; `null` when `ok`. */
    since: z.string().nullable(),
    /** How many finished runs in a row have failed; `0` when `ok`. */
    streak: z.number().int().min(0),
    /** The run the reason was read from; `null` when `ok`. */
    lastRunId: z.string().nullable(),
    /**
     * How many runs of the streak started after the schedule last changed
     * (turned on, edited or approved) and after DorkOS began counting failing
     * streaks (v0.135.3). Needs you asks for two (DOR-4127), so runs from
     * before an edit, or from before an upgrade, never raise a card. Absent
     * from an older server, which reads as none.
     */
    recentStreak: z.number().int().min(0).optional(),
  })
  .openapi('TaskHealth');

export type TaskHealth = z.infer<typeof TaskHealthSchema>;

export const TaskRunTriggerSchema = z
  .enum(['scheduled', 'manual', 'agent'])
  .openapi('TaskRunTrigger');

export type TaskRunTrigger = z.infer<typeof TaskRunTriggerSchema>;

/**
 * An agent setting a schedule's mode, or approving it (DOR-3703), as the task
 * shows it: which agent (its home, and its name when DorkOS can say), when, and
 * the mode before and after.
 */
export const TaskAgentModeRecordSchema = z
  .object({
    kind: z.enum(['approved', 'set_mode']),
    agentPath: z.string(),
    agentName: z.string().nullable().optional(),
    at: z.string(),
    mode: PermissionModeSchema,
    previousMode: PermissionModeSchema.nullable(),
  })
  .openapi('TaskAgentModeRecord');

/** {@link TaskAgentModeRecordSchema}. */
export type TaskAgentModeRecord = z.infer<typeof TaskAgentModeRecordSchema>;

/**
 * A task whose SKILL file changed outside the task tools runs capped at Don't
 * ask until it is approved again (DOR-3703, M4): when the cap first held for
 * this file, whether only a person can lift it now (its agent had no ordinary
 * chat lately to lift it from), and the diff a person approves from.
 */
export const TaskFileCapSchema = z
  .object({
    at: z.string(),
    needsPerson: z.boolean(),
    /** The file's hash when the cap held: approving binds to it, or `null` when unreadable. */
    hash: z.string().nullable(),
    /** The file as last approved, for the diff; `null` when it was not kept. */
    previous: z.string().nullable(),
    /** The file as it was when the cap held, for the diff; `null` when not kept. */
    current: z.string().nullable(),
  })
  .openapi('TaskFileCap');

/** {@link TaskFileCapSchema}. */
export type TaskFileCap = z.infer<typeof TaskFileCapSchema>;

/**
 * A task whose next run would be capped though no cap stands yet (DOR-5060):
 * no approval covers the prompt it runs, so a person approves the file as it
 * is now from this review, bound to the hash it shows.
 */
export const TaskFileReviewSchema = z
  .object({
    /** The hash of the prompt it runs: approving binds to it. */
    hash: z.string(),
    /** The file as last approved, for the diff; `null` when nothing was kept. */
    previous: z.string().nullable(),
    /** The prompt it runs, for the diff; `null` when too long to show. */
    current: z.string().nullable(),
  })
  .openapi('TaskFileReview');

/** {@link TaskFileReviewSchema}. */
export type TaskFileReview = z.infer<typeof TaskFileReviewSchema>;

export { isSpecificPermissionRule } from './permission-rules.js';

/** A Claude Code permission rule proposed for one scheduled task's runs. */
export const TaskPermissionRuleSchema = z
  .string()
  .trim()
  .min(1)
  .max(300)
  .refine((rule) => isSpecificPermissionRule(rule), {
    message: 'Permission rules must name a specific action',
  });

/** At most twenty exact Claude Code permission rules for one scheduled task. */
export const TaskPermissionRulesSchema = z.array(TaskPermissionRuleSchema).max(20);

/**
 * One connector read request matched to an exact account and operation revision (DOR-4832): what
 * a person saw on the card and approves. The run gets the rule for that pair only while its file
 * still asks for the request.
 */
export const ConnectorReadMatchSchema = z
  .object({
    request: z.string().refine(isConnectorReadRequest),
    connectionId: z.string().regex(CONNECTOR_READ_ID),
    operationRevisionId: z.string().regex(CONNECTOR_READ_ID),
  })
  .openapi('ConnectorReadMatch');

/** A {@link ConnectorReadMatchSchema} a person approved, for the schedule's agent at the time. */
export const ApprovedConnectorReadSchema = ConnectorReadMatchSchema.extend({
  /** The agent it was approved for, set by the server; another agent never gets it. */
  agentId: z.string().min(1),
}).openapi('ApprovedConnectorRead');

/** What one schedule's `connector-reads` request resolves to for its owner right now. */
export const TaskConnectorReadSchema = z
  .object({
    request: z.string(),
    /** The app: from DorkOS's grants when matched, else as the request names it. */
    toolkit: z.string(),
    /** The operation: from DorkOS's grants when matched, else as the request names it. */
    operationSlug: z.string(),
    /**
     * `approved`: runs now. `ready`: can be approved as shown. `stale`: its approved revision is
     * no longer granted, and the newest one can be approved instead. `refused`: can't be approved.
     */
    status: z.enum(['approved', 'ready', 'stale', 'refused']),
    /** Why it can't be approved, when `refused`. */
    reason: z
      .enum([
        'no_agent',
        'no_connection',
        'several_connections',
        'not_granted',
        'not_a_read',
        'unavailable',
      ])
      .optional(),
    /** The matched account and revision, absent when `refused`. */
    connectionId: z.string().optional(),
    connectionLabel: z.string().optional(),
    operationRevisionId: z.string().optional(),
    toolkitVersion: z.string().optional(),
  })
  .openapi('TaskConnectorRead');

/** `GET /api/tasks/:id/connector-reads`. */
export const TaskConnectorReadsResponseSchema = z
  .object({ reads: z.array(TaskConnectorReadSchema) })
  .openapi('TaskConnectorReadsResponse');

/** `POST /api/tasks/:id/connector-reads`: approve exactly the matches the person saw. */
export const ApproveTaskConnectorReadsRequestSchema = z
  .object({ reads: z.array(ConnectorReadMatchSchema).min(1).max(MAX_CONNECTOR_READ_REQUESTS) })
  .openapi('ApproveTaskConnectorReadsRequest');

export const TaskSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    displayName: z.string().nullable().optional(),
    description: z.string().nullable().optional(),
    prompt: z.string(),
    /**
     * The cron this schedule RUNS on: a person's own timing when they set one
     * for a package's schedule, otherwise what its file says (DOR-2302). The
     * scheduler, the approval grant and the next-runs preview all read this.
     */
    cron: z.string().nullable(),
    /** The timezone this schedule runs in — a person's own, else its file's. */
    timezone: z.string().nullable(),
    /**
     * The cron the schedule's own file declares, whatever runs.
     *
     * The same as {@link TaskSchema.cron} unless {@link TaskSchema.timingOverridden}:
     * for a schedule that came with an installed package, this is the package's
     * timing, which a person can put back with `resetTiming`.
     */
    defaultCron: z.string().nullable().default(null),
    /** The timezone the schedule's own file declares. See {@link TaskSchema.defaultCron}. */
    defaultTimezone: z.string().nullable().default(null),
    /**
     * Whether this schedule runs on a person's own timing rather than its file's.
     *
     * Only a schedule that came with an installed package can carry one: its
     * file is the package's and DorkOS never writes it, so the person's choice
     * is kept by DorkOS instead and survives the package's updates. A flag
     * rather than a comparison, because the package can later ship the very
     * value the person chose and their choice still stands.
     */
    timingOverridden: z.boolean().default(false),
    /**
     * Whether an installed package owns this schedule's file, as DorkOS last
     * found it (DOR-2272).
     *
     * `record`: the package lists the file, so its next update puts its own copy
     * back. DorkOS does not change what the schedule does; its switch and its
     * timing can still be changed, and a person can make their own copy.
     * `legacy`: the package was installed by an older DorkOS, which kept no list
     * of its files, so DorkOS cannot yet tell them from the person's and treats
     * the schedule the same way until the package's next update. `null`: the
     * schedule is the person's own.
     */
    packageOwned: z.enum(['record', 'legacy']).nullable().default(null).openapi({
      description:
        "Whether an installed package owns this schedule's file: 'record' (the package lists it), 'legacy' (installed before DorkOS kept file lists), or null (the person's own).",
    }),
    /**
     * Whether a person declined this schedule as it reads now (DOR-2097).
     *
     * Only a schedule an installed package owns can be declined rather than
     * deleted: removing its file would break the package. A declined schedule
     * never runs and asks nobody. When the package changes the schedule, it asks
     * again and this reads false.
     */
    declined: z.boolean().optional().openapi({
      description:
        'Whether a person declined this schedule as it reads now. A declined schedule never runs and asks again only when its file changes.',
    }),
    /**
     * Whether this is one project's copy of a global schedule marked
     * `scope: project` (DOR-3376). Its switch and timing belong to this project
     * alone; what it does is the shared file's, which DorkOS never rewrites for
     * one project. Absent reads as false.
     */
    projectOnly: z.boolean().optional().openapi({
      description:
        "True when this is one project's copy of a global schedule that only runs inside a project. Its switch and timing are this project's; its file is shared. Absent means false.",
    }),
    /**
     * Whether a person is offered "Turn on" (DOR-3309): the schedule's file now
     * says on, and a file may switch a schedule off but never on, so it stayed
     * off. Absent reads as false.
     */
    offersTurnOn: z.boolean().optional().openapi({
      description:
        'True when the schedule stayed off although its file now says on. A file can switch a schedule off but never on, so a person is offered Turn on. Absent means false.',
    }),
    /**
     * What changed since this schedule was last approved, for a schedule
     * waiting again (DOR-2323): each part of the approved work that differs,
     * with its approved value and the one that would run now. Empty when the
     * schedule is not waiting, or nobody approved it before.
     */
    approvalChanges: z
      .array(
        z.object({
          field: z.enum([
            'prompt',
            'cron',
            'timezone',
            'name',
            'runtime',
            'model',
            'effort',
            'maxRuntime',
            'sticky',
            'account',
          ]),
          from: z.union([z.string(), z.number(), z.boolean(), z.null()]),
          to: z.union([z.string(), z.number(), z.boolean(), z.null()]),
          /**
           * Whose value changed: the schedule's own (`schedule`), or its agent's
           * runtime, model or effort, which a schedule that leaves that part
           * unset follows, changed outside DorkOS (`agent`, DOR-2337).
           */
          via: z.enum(['schedule', 'agent']).default('schedule'),
        })
      )
      .default([])
      .openapi({
        description:
          "For a schedule waiting for approval again: each part of the approved work that changed since it was approved, with the approved value (from) and the one that would run now (to). via 'agent' marks a change to the agent's own runtime, model or effort that this schedule follows.",
      }),
    agentId: z.string().nullable().default(null),
    enabled: z.boolean(),
    /**
     * Whether every run of this schedule resumes ONE persistent session instead
     * of starting fresh (DOR-1571).
     *
     * `false` (the default) is the isolated-per-run behavior: each fire gets its
     * own session keyed by the run's id and carries no context forward. `true`
     * makes every fire share one derived, stable session (`sticky-<taskId>`), so
     * the agent accumulates context across runs — "here's what changed since last
     * time". Run history stays per-run either way; a sticky run's `sessionId`
     * simply points at the shared session, so any run in the history opens the
     * same growing transcript.
     */
    sticky: z.boolean().default(false),
    /**
     * True when this task reads mail, web pages or another app's text (DOR-3969). Every turn of
     * its runs is then treated as one that read outside words: what it posts is kept marked, and
     * a send in it asks first. Present only when true. Anyone may set it; only a person sets it
     * back to false, and DorkOS keeps its own record of it, so editing the file back cannot clear
     * it.
     */
    readsOutsideText: z.boolean().optional(),
    maxRuntime: z.number().int().nullable(),
    permissionMode: PermissionModeSchema,
    /** The mode the proposer asked a person to approve; never an applied grant. */
    requestedPermissionMode: PermissionModeSchema.nullable().optional(),
    /** Exact task-run rules the proposer asked a person to approve. */
    requestedAllow: TaskPermissionRulesSchema.nullable().optional(),
    /** Exact task-run rules a person approved; never written to folder settings. */
    approvedAllow: TaskPermissionRulesSchema.nullable().optional(),
    /** Connector reads its file asks for, as `<toolkit>:<OPERATION_SLUG>` (DOR-4832). */
    requestedConnectorReads: z.array(z.string()).max(MAX_CONNECTOR_READ_REQUESTS).optional(),
    /** Connector reads a person approved, each pinned to an exact account and revision. */
    approvedConnectorReads: z.array(ApprovedConnectorReadSchema).optional(),
    /** Read-time, person-only preview; absent for older servers and agent callers. */
    ...TaskReviewPresentationSchema.shape,
    /**
     * Which agent runtime this task's runs execute on, or `null` to follow the
     * task's agent (DOR-1615).
     *
     * `null` is the answer every task had before this field existed and stays
     * the default: the target agent's manifest `runtime`, and the server's
     * default runtime for a task with no agent. A value here overrides both.
     *
     * A plain string rather than the runtime enum, on the same rule the
     * `schedule:` block states: whether a runtime can take this run is a
     * question about what is REGISTERED where it fires, answered when it fires.
     */
    runtime: z.string().nullable().default(null),
    /**
     * The model this task's runs execute on, in the RESOLVED runtime's own id
     * space, or `null` to follow the agent and the server default (DOR-1347).
     *
     * Unvalidated at write, exactly as the agent manifest's `model` is: a model
     * catalog is remote and a runtime can be disconnected while somebody edits,
     * so a spelling nothing offers is reported at run time, not refused here.
     */
    model: z.string().nullable().default(null),
    /**
     * How hard the model thinks during this task's runs, on the shared effort
     * ladder, or `null` to follow the agent and the server default.
     */
    effort: EffortLevelSchema.nullable().default(null),
    /**
     * Which Claude account this task's runs start on, as a registry id, or
     * `null` to follow the agent and then the default (DOR-2384). It decides
     * which subscription pays for a run. Only claude-code runs use it, and only
     * when a run starts a conversation: a sticky schedule stays on the account
     * its conversation began on.
     */
    account: z.string().nullable().default(null),
    /**
     * Whether runs stay on the account this task resolves to (DOR-5097). False:
     * a run whose account is out of usage or signed out runs on another
     * signed-in account with room, and its run history says so. True: that run
     * fails with a plain sentence instead. Present only when true.
     */
    accountPinned: z.boolean().optional(),
    /**
     * A one-shot task: no cron, it runs once as soon as it is armed (DOR-4315).
     * Absent reads as `false`. Only the task tools set it.
     */
    runOnce: z.boolean().optional(),
    /** When a one-shot task's one run started, or `null` until it has. */
    ranOnceAt: z.string().nullable().optional(),
    status: TaskStatusSchema,
    /** Who approved the current task content, when, and through which surface or policy. */
    ...TaskApprovalReceiptSchema.shape,
    filePath: z.string(),
    createdAt: z.string(),
    updatedAt: z.string(),
    /**
     * Why this schedule should exist, in the proposer's own words.
     *
     * An agent has to give one — a proposal an operator is asked to approve has
     * to make its own case. A person creating their own schedule owes nobody an
     * explanation, so their tasks carry `null`.
     */
    reason: z.string().nullable().default(null),
    /** The session an agent proposed this from, so the conversation behind it can be opened. */
    proposedBySessionId: z.string().nullable().default(null),
    /** The working directory of the proposing session — the key an agent identity resolves from. */
    proposedByAgentPath: z.string().nullable().default(null),
    /**
     * What to call the proposer, resolved when the task is READ rather than
     * stored: an agent can be renamed or have its identity revoked, and a name
     * written into the row at proposal time would outlive both. `null` when
     * nothing resolves, which is what the "An agent" fallback is for.
     */
    proposedByName: z.string().nullable().default(null),
    /**
     * Where this schedule came from, when that is not a person using DorkOS.
     *
     * `file` means DorkOS found a `schedule:` block in a SKILL.md on disk and
     * made this schedule from it — nobody asked for it through the app. The
     * approval card reads this to say so honestly: a file-found schedule shows
     * the file it came from, never "an agent proposed this".
     *
     * `null` is every other schedule — one a person made, or one an agent
     * proposed, which `proposedByAgentPath` tells apart.
     */
    origin: z.enum(['file']).nullable().default(null),
    /**
     * Who wrote `reason`.
     *
     * `dorkos` means DorkOS did — "this file changed since you approved it", or
     * a complaint naming a setting it cannot read. The approval card shows those
     * words plainly; anything else is the proposer's own case and is quoted as
     * such. `null` on every schedule a person or an agent explained themselves.
     */
    reasonSource: z.enum(['dorkos']).nullable().default(null),
    /**
     * The turn marks the schedule was created or last edited under, or null for an unmarked
     * turn or a person's own schedule (DOR-3036). A marked schedule waits for a person, whatever
     * the trust preset; approving it clears this.
     */
    originMarks: ScheduleOriginMarksSchema.nullable().optional(),
    /**
     * Whether a marked turn ever created or edited the schedule (fewer asks §7.1). Unlike
     * `originMarks`, an approval never clears it: the "Outside text" switch never lets a read
     * through in one of its runs. Absent when none did.
     */
    flaggedOrigin: z.literal(true).optional(),
    /**
     * The last time an agent set this schedule's mode or approved it (DOR-3703):
     * who, when, and old → new mode, so the task itself shows what an agent armed.
     * `null` or absent when no agent has. Response-only.
     */
    agentModeRecord: TaskAgentModeRecordSchema.nullable().optional(),
    /**
     * Set while its SKILL file differs from the one last approved, so its runs
     * are capped at Don't ask (DOR-3703, M4). Absent otherwise. Response-only.
     */
    fileCap: TaskFileCapSchema.nullable().optional(),
    /**
     * Set while its next run would be capped but no cap stands yet, so a person
     * can approve its file as it is now (DOR-5060). Absent otherwise. Response-only.
     */
    fileReview: TaskFileReviewSchema.optional(),
    /**
     * Held for a person, but nothing is waiting on them (DOR-3425): the file of a
     * schedule whose agent is at Full autonomy asks for more than was approved. It
     * stays a row under Needs you, with no knock and no escalation.
     */
    quietHold: z.boolean().optional(),
    nextRun: z.string().nullable().optional(),
    /**
     * When the schedule last started a run (ISO 8601), or null when it never
     * has. Response-only; ABSENT from an older server.
     */
    lastRunAt: z.string().nullable().optional(),
    /**
     * The next few times this cron would fire. ISO 8601 UTC, soonest first.
     *
     * **Populated only for a schedule waiting for approval.** That is where the
     * question lives — the operator is deciding whether a cron they did not
     * write means what the agent says it means — and it is the one place the
     * live job cannot answer, because a parked schedule is never registered.
     * Every other task reports `[]`: reading a cron costs a throwaway job
     * construction per task per request, and no surface asks for it there.
     */
    nextRuns: z.array(z.string()).default([]),
    /**
     * The project the schedule runs in: the project of its agent's folder, the
     * folder a run starts in (spec `flow-multiproject` §6.2). Response-only,
     * stamped by the server, which can run git; null when that folder is in no
     * repository or the schedule has no agent. ABSENT from an older server.
     */
    project: ProjectRefSchema.nullable().optional(),
    /**
     * Whether the schedule's last finished run did its job (DOR-3123).
     * Response-only, stamped by the server from run history. ABSENT from an
     * older server, which a reader treats as healthy.
     */
    health: TaskHealthSchema.optional(),
  })
  .openapi('Task');

export type Task = z.infer<typeof TaskSchema>;
/** What one of a schedule's connector read requests resolves to for its owner. */
export type TaskConnectorRead = z.infer<typeof TaskConnectorReadSchema>;
/** `GET /api/tasks/:id/connector-reads`. */
export type TaskConnectorReadsResponse = z.infer<typeof TaskConnectorReadsResponseSchema>;
/** One connector read a person approved. */
export type ApprovedConnectorRead = z.infer<typeof ApprovedConnectorReadSchema>;
/** One connector read request matched to an exact account and revision. */
export type ConnectorReadMatch = z.infer<typeof ConnectorReadMatchSchema>;

/** One Claude account as a run's history names it: its id and what it was called then. */
const TaskRunAccountSchema = z.object({
  id: z.string(),
  label: z.string().nullable(),
});

/**
 * A scheduled run that started on another account than its own (DOR-5097):
 * the account it would have used, the one it ran on, and why it moved.
 */
export const TaskRunAccountMoveSchema = z
  .object({
    from: TaskRunAccountSchema,
    to: TaskRunAccountSchema,
    reason: z.enum(['limited', 'nearly-out', 'signed-out']),
  })
  .openapi('TaskRunAccountMove');

export type TaskRunAccountMove = z.infer<typeof TaskRunAccountMoveSchema>;

export const TaskRunSchema = z
  .object({
    id: z.string(),
    scheduleId: z.string(),
    status: TaskRunStatusSchema,
    startedAt: z.string().nullable(),
    finishedAt: z.string().nullable(),
    durationMs: z.number().int().nullable(),
    outputSummary: z.string().nullable(),
    error: z.string().nullable(),
    sessionId: z.string().nullable(),
    trigger: TaskRunTriggerSchema,
    /**
     * The runtime this run ACTUALLY ran on, stamped at dispatch (DOR-1615).
     *
     * The resolved answer, not the task's setting: a task that names no runtime
     * still records the one its agent resolved to, so run history says what
     * happened rather than what was configured — and a task whose agent moved to
     * another runtime last week does not rewrite its own past.
     *
     * `null` on every run recorded before this column existed.
     */
    resolvedRuntime: z.string().nullable().default(null),
    /**
     * The model this run RESOLVED to, stamped at dispatch (DOR-1347).
     * `null` when nothing chose one — the runtime picked — or on a run older
     * than the column.
     *
     * **One caveat, and it is narrow.** A STICKY task resumes a session that is
     * still resident, and a resident session keeps the model it was created
     * with: the runtime reads `session.model` once, when the record is made, and
     * a per-send override does not reach an existing one. So if a sticky task's
     * model is changed between fires, this field reports the newly resolved
     * model while the turn actually continued on the old one, until the session
     * is evicted and remade. The runtime never lies this way — a change of
     * RUNTIME forces a fresh session (`sticky-session.ts`), so the gap is
     * model-only and confined to one runtime. Non-sticky runs, which are every
     * task's default, always create their session fresh and are exact.
     */
    resolvedModel: z.string().nullable().default(null),
    /**
     * The tools this run reached for and could not have, because nobody was
     * there to approve them (DOR-2101).
     *
     * Runtime names, exactly as the runtime reported them (`Bash`,
     * `mcp__gmail__search`) — the reader turns them into words with
     * `readableToolName`. Deduplicated and in the order they were first
     * refused.
     *
     * TOOLS only, which is narrower than the run's summary line. DorkOS
     * refuses three things for want of a person, and the other two — a
     * question, an MCP elicitation — are the run trying to TALK to somebody,
     * not act. A row that said "could not use AskUserQuestion" would be naming
     * a conversation as a tool. The summary sentence and `tasks.ask_refused`
     * still fold all three, because they answer the wider question of what
     * went unanswered.
     *
     * Persisted so run history can say what a `needs_attention` run was denied
     * without a person cross-referencing the activity feed for it. A run with
     * anything in this list is never `completed` (DOR-3123).
     *
     * `null` on a run recorded before this column existed; `[]` on a run that
     * was refused nothing.
     */
    refusedTools: z.array(z.string()).nullable().default(null),
    /**
     * Set when this run ran capped at Don't ask because its SKILL file changed
     * outside the task tools (DOR-3703, M4). Its `refusedTools` are the steps
     * the cap refused. Absent on an uncapped run.
     */
    cappedAt: z.enum(['dontAsk']).nullable().optional(),
    /**
     * On a capped run, the SKILL file that capped it: its path, the attested
     * hash (`none` when nothing was attested yet) and the hash the file read
     * as (`null` when unreadable) (DOR-5060). Absent on an uncapped run.
     */
    cappedFile: z
      .object({ path: z.string(), from: z.string(), to: z.string().nullable() })
      .nullable()
      .optional(),
    /**
     * How much a `needs_attention` run got done (DOR-3123); `null` on every
     * other status.
     */
    outcome: TaskRunOutcomeSchema.nullable().default(null),
    /**
     * The scheduled occurrence this run stood for, ISO 8601 (DOR-2718).
     *
     * Not when it started. A computer asleep at 09:00 that wakes at 09:40 runs
     * the 09:00 occurrence then, and records `scheduledFor` 09:00 beside a
     * `startedAt` of 09:40 — the gap is how late it ran. A run skipped for
     * being too late carries it too, so its row says which occurrence it was.
     *
     * `null` for manual and agent runs, which stood for no occurrence, and on
     * every run recorded before this column existed.
     */
    scheduledFor: z.string().nullable().default(null),
    /**
     * Earlier occurrences that never ran while the computer slept, counted on
     * the run that did fire (DOR-2718). Capped at 1000: a run history reading
     * 1000 means "1000 or more".
     *
     * `null` for manual and agent runs and on every run recorded before this
     * column existed; `0` on a scheduled run that missed nothing.
     */
    missedTicks: z.number().int().nullable().default(null),
    /**
     * The account this run moved to because its own was out of usage or signed
     * out (DOR-5097), and why. Absent when it started on its own account.
     */
    accountMove: TaskRunAccountMoveSchema.optional(),
    /** Set when a schedule that remembers started over, as its agent moved computers. */
    startedOver: z.literal(true).optional(),
    createdAt: z.string(),
  })
  .openapi('TaskRun');

export type TaskRun = z.infer<typeof TaskRunSchema>;

/**
 * What happened when somebody asked to stop a run.
 *
 * `stopping` means a runner has the request. `already_finished` means there was
 * nothing left to stop. A request nothing acknowledged is not a success and
 * never answers 200 — see the cancel route.
 */
export const CancelTaskRunResponseSchema = z
  .object({
    success: z.literal(true),
    state: z.enum(['stopping', 'already_finished']),
  })
  .openapi('CancelTaskRunResponse');

export type CancelTaskRunResponse = z.infer<typeof CancelTaskRunResponseSchema>;

/** Body of `PATCH /api/tasks/runs/:id`: the one change a person can make to a run is to stop it. */
export const CancelTaskRunRequestSchema = z
  .object({ status: z.literal('cancelled') })
  .strict()
  .openapi('CancelTaskRunRequest');

/** Body of `PATCH /api/tasks/runs/:id`. */
export type CancelTaskRunRequest = z.infer<typeof CancelTaskRunRequestSchema>;

export const TaskTemplateSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    displayName: z.string().optional(),
    description: z.string(),
    prompt: z.string(),
    cron: z.string(),
    timezone: z.string().optional(),
  })
  .openapi('TaskTemplate');

export type TaskTemplate = z.infer<typeof TaskTemplateSchema>;

/**
 * The fields `CreateTaskRequestSchema` must not accept more loosely than the
 * SKILL.md frontmatter it gets written into (DOR-1432 stage-2 review).
 *
 * ## Why this is a security boundary and not tidiness
 *
 * `POST /api/tasks` writes the request into a SKILL.md and immediately reads it
 * back with `SkillFrontmatterSchema`. Whether that re-parse SUCCEEDS decides
 * which of two code paths creates the row, and only one of them ran the
 * permission clamp. So any field this schema accepts and the frontmatter
 * rejects is a switch a caller can flip to choose its own write path — which is
 * how an agent that is forbidden from naming `permissionMode` could still land
 * a `bypassPermissions` schedule, by sending `maxRuntime: 'banana'` on an
 * install whose operator sits at full autonomy.
 *
 * The route no longer depends on the re-parse for that (both paths are clamped
 * now, which is the structural fix). These mirrors are the second layer: they
 * stop the divergence existing at all.
 *
 * ## Mirrored by VALUE, on purpose
 *
 * `@dorkos/skills` holds the frontmatter schema and depends on this package —
 * so importing it here would be a dependency cycle, the same boundary
 * `TASK_PERMISSION_MODES` documents from the other side. The values are
 * therefore restated, and
 * `packages/skills/src/__tests__/task-request-drift.test.ts` asserts the two
 * sides agree, so they cannot drift apart in silence.
 *
 * **`name` is deliberately absent from these mirrors.** The route slugifies it
 * before writing, so the constraint belongs on `slugify(name)` rather than on
 * `name`, and Zod is the wrong place for it; `routes/tasks.ts` checks the
 * derived slug and answers 400. `slugify` can return the empty string (`'!!!'`
 * does it), which the frontmatter's name rule rejects — the third way the same
 * trick worked.
 *
 * Mirrors `DurationSchema`'s regex in `@dorkos/skills` (`duration.ts`). Paired
 * with a `.min(1)` at the use site, standing in for that schema's non-empty
 * refinement, because this pattern alone also matches `''`.
 */
export const TASK_DURATION_PATTERN = /^(?:\d+h)?(?:\d+m)?(?:\d+s)?$/;

/**
 * Mirrors `DURATION_MAX_LENGTH` in `@dorkos/skills` (`duration.ts`).
 *
 * The pattern above says nothing about LENGTH, and `\d+` is happy to match half
 * a megabyte of digits. `'9'.repeat(500_000) + 'h'` therefore passed every check
 * this schema made and was handed straight to `parseDuration`, which is the
 * whole exploit — a duration nobody could mean, sized to be expensive rather
 * than to say a time. A real one is a handful of characters.
 *
 * @see {@link TASK_DURATION_PATTERN} for why these mirrors exist.
 */
export const TASK_DURATION_MAX = 32;

/**
 * Mirrors `SkillFrontmatterSchema.description`'s cap in `@dorkos/skills`.
 *
 * @see {@link TASK_DURATION_PATTERN} for why these mirrors exist.
 */
export const TASK_DESCRIPTION_MAX = 1024;

export const CreateTaskRequestSchema = z
  .object({
    name: z.string().min(1),
    displayName: z.string().optional(),
    /**
     * Capped to match `SkillFrontmatterSchema`'s `description` — see
     * {@link TASK_DURATION_PATTERN} for why a field looser here than in the
     * frontmatter is a security bug and not a convenience.
     */
    description: z.string().min(1).max(TASK_DESCRIPTION_MAX),
    prompt: z.string().min(1),
    /** At most 256 bytes, so a run's start frame fits its budget. See `task-cron.ts`. */
    cron: TaskCronSchema.min(1).nullable().optional(),
    /**
     * An IANA timezone like `Europe/Berlin`. Non-empty: the frontmatter
     * defaults this to `UTC` when the key is absent, so an empty string is not
     * "use the default" — it writes `timezone: ''` into the file and the row,
     * which is a timezone nothing can read.
     */
    timezone: z.string().min(1).nullable().optional(),
    target: z.string().min(1),
    enabled: z.boolean().optional().default(true),
    /**
     * A duration like `5m`, `1h`, `30s`, `2h30m`. Validated to the same shape
     * the frontmatter accepts — see {@link TASK_DURATION_PATTERN} — and to the
     * same length, see {@link TASK_DURATION_MAX}.
     */
    maxRuntime: z
      .string()
      .min(1)
      .max(TASK_DURATION_MAX)
      .regex(TASK_DURATION_PATTERN)
      .nullable()
      .optional(),
    /**
     * Whether every run resumes one persistent session (DOR-1571). Omitted means
     * off — the isolated-per-run default. See {@link TaskSchema.sticky}.
     */
    sticky: z.boolean().optional(),
    /**
     * Set true when this task reads mail, web pages or another app's text (DOR-3969). See
     * {@link TaskSchema.readsOutsideText}. An agent may send only `true`.
     */
    readsOutsideText: z.boolean().optional(),
    /**
     * Which agent runtime this task's runs execute on (DOR-1615).
     *
     * Omitted or `null` means "the agent's runtime" — the default every task
     * had before this field existed. Agent-writable: it chooses WHICH backend
     * does the work, not how much power the run has, and an agent that could
     * already write the `prompt` can do far more than pick a runtime.
     *
     * Mirrors `ScheduleBlockSchema.runtime` in `@dorkos/skills` — a plain
     * non-empty string, because registration is a question about the machine
     * that fires the run. The drift guard is
     * `packages/skills/src/__tests__/task-request-drift.test.ts`.
     */
    runtime: z.string().min(1).nullable().optional(),
    /**
     * The model this task's runs execute on, in the resolved runtime's own id
     * space (DOR-1347). Omitted or `null` follows the agent, then the server's
     * per-runtime default. Deliberately unvalidated — see {@link TaskSchema.model}.
     */
    model: z.string().min(1).nullable().optional(),
    /** How hard the model thinks during this task's runs. `null` = follow the agent. */
    effort: EffortLevelSchema.nullable().optional(),
    /**
     * Which Claude account this task's runs start on, as a registry id
     * (DOR-2384). Omitted or `null` follows the agent, then the default. Not
     * checked against the registry at write, for the reason
     * {@link TaskSchema.model} gives: an id nobody registered falls through the
     * launch ladder at run time. Mirrors `ScheduleBlockSchema.account`.
     */
    account: z.string().min(1).nullable().optional(),
    /**
     * How much this schedule's runs may do without asking.
     *
     * **Deliberately without a default** (spec `full-power-defaults`, D6). It
     * used to default to `'acceptEdits'` here, which meant every unattended run
     * started at one fixed power level no matter what the operator had chosen
     * for everything else. Omitting it now means "use my level", and the route
     * resolves it: the configured trust stop, mapped through the runtime the
     * scheduler actually drives, and `'acceptEdits'` when nothing is configured —
     * byte-for-byte the old behavior for anyone who never answered the power
     * door.
     *
     * Leaving it undefined here is also what lets the route's operator-only
     * guard tell a caller that SENT the field from one that did not.
     */
    permissionMode: PermissionModeSchema.optional(),
    /** A requested mode for the approval card. This field grants nothing. */
    requestedPermissionMode: PermissionModeSchema.optional(),
    /** Requested task-scoped Claude Code rules. This field grants nothing. */
    requestedAllow: TaskPermissionRulesSchema.optional(),
    /**
     * Why this schedule should exist, in the proposer's own words.
     *
     * Optional here and REQUIRED by the route for a caller that does not clear
     * the agent bar, because those are two different questions. A person
     * creating their own task owes nobody an explanation and sends none; a
     * caller whose task will park at `pending_approval` is proposing, and a
     * proposal with nothing to read is one the operator cannot judge. Zod cannot
     * express "required depending on who is asking", so the route asks.
     */
    reason: z.string().optional(),
  })
  .openapi('CreateTaskRequest');

export type CreateTaskRequest = z.infer<typeof CreateTaskRequestSchema>;

/** Input type for creating a schedule (before Zod defaults are applied). */
export type CreateTaskInput = z.input<typeof CreateTaskRequestSchema>;

// === Shapes (DOR-355) ===

/**
 * The shape of a sidebar tab id: starts alphanumeric, then alphanumerics, `_`,
 * `.`, `:`, and `-`. Bounds stored Shape metadata so a manifest cannot carry
 * arbitrary garbage into `.dork/manifest.json`. The `:` (a legacy
 * `extId:tabId` namespace separator) stays accepted so existing Shape
 * manifests that pinned a contributed tab keep validating.
 *
 * Keep in sync with the mirrors in `@dorkos/marketplace` `manifest-schema.ts`
 * (`sidebarTab`) and the server's `openapi-registry.ts` `LocalShapeLayoutSchema`.
 */
const SIDEBAR_TAB_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_.:-]*$/;

/**
 * A client's snapshot of the live workspace chrome, for a capture-current fork.
 *
 * Deliberately a **partial** of the Shape manifest's `layout` (not the whole
 * thing): a client may only report the fields it can genuinely observe, and the
 * server merges field-wise over the source Shape's layout, so an omitted field
 * keeps the source's value. Sending a whole layout would let a client that has
 * no state behind a field (the web cockpit has none behind
 * `focusDashboardSections`) silently erase the source Shape's value.
 *
 * Field shapes mirror `ShapeLayoutSchema` in `@dorkos/marketplace`
 * (`manifest-schema.ts`) — keep the three mirrors in sync (that one, this one,
 * and the server's `LocalShapeLayoutSchema` in `openapi-registry.ts`).
 */
export const ShapeLiveLayoutCaptureSchema = z
  .object({
    sidebarOpen: z.boolean().optional().describe('Whether the sidebar is open right now.'),
    sidebarTab: z
      .string()
      .min(1)
      .max(200)
      .regex(SIDEBAR_TAB_ID_PATTERN, 'Not a valid sidebar tab id')
      .optional()
      .describe(
        'The selected sidebar tab. Report it only where the person picked a tab ' +
          'from a sidebar tab strip the host renders; omit it otherwise, and the ' +
          "source Shape's value is kept."
      ),
    openPanels: z
      .array(z.enum(['settings', 'tasks', 'relay', 'picker']))
      .optional()
      .describe('Panels open right now.'),
    focusDashboardSections: z
      .array(z.string())
      .optional()
      .describe('Dashboard sections to order first. No client observes this today.'),
  })
  .openapi('ShapeLiveLayoutCapture');

/** A client's partial snapshot of live workspace chrome for a fork. */
export type ShapeLiveLayoutCapture = z.infer<typeof ShapeLiveLayoutCaptureSchema>;

/**
 * Request body for `POST /api/shapes/:name/fork`. `as` names the new Shape
 * (defaults to `<name>-fork`); `captureCurrent` snapshots the live arrangement
 * when forking the active Shape; `liveLayout` carries the chrome the server
 * cannot see for itself.
 */
export const ForkShapeRequestSchema = z
  .object({
    as: z
      .string()
      .min(1)
      .optional()
      .describe('New Shape name (kebab-case). Defaults to `<name>-fork`.'),
    captureCurrent: z
      .boolean()
      .optional()
      .describe(
        'Snapshot the live arrangement (enabled extensions + chrome) when forking the active Shape.'
      ),
    liveLayout: ShapeLiveLayoutCaptureSchema.optional().describe(
      'The client’s live chrome, merged field-wise over the source Shape’s layout. ' +
        'Only honored alongside `captureCurrent` on the active Shape.'
    ),
  })
  .openapi('ForkShapeRequest');

/** Request body for forking a Shape. */
export type ForkShapeRequest = z.infer<typeof ForkShapeRequestSchema>;

export const UpdateTaskRequestSchema = z
  .object({
    name: TaskNameSchema.optional(),
    displayName: z.string().nullable().optional(),
    description: z.string().min(1).optional(),
    prompt: z.string().min(1).optional(),
    /** At most 256 bytes; see {@link CreateTaskRequestSchema}. */
    cron: TaskCronSchema.min(1).nullable().optional(),
    /**
     * An IANA timezone like `Europe/Berlin`. Non-empty: the frontmatter
     * defaults this to `UTC` when the key is absent, so an empty string is not
     * "use the default" — it writes `timezone: ''` into the file and the row,
     * which is a timezone nothing can read.
     */
    timezone: z.string().min(1).nullable().optional(),
    enabled: z.boolean().optional(),
    /**
     * A duration like `5m`, `1h`, `30s`, `2h30m`, or `null` to remove the cap.
     *
     * Validated exactly as {@link CreateTaskRequestSchema} validates it, which
     * it was not until DOR-1481 — see {@link TASK_DURATION_PATTERN} for why an
     * update accepted more loosely than the frontmatter it is written into is a
     * security bug and not a convenience. Two things went wrong with a value
     * this used to wave through: `parseDuration('10 minutes')` returns 0, which
     * takes the run's time limit off altogether, and the same string written to
     * the SKILL.md makes the file unreadable to every later sync. Capped at
     * {@link TASK_DURATION_MAX} for a third reason: shape alone let a caller
     * send half a megabyte of digits.
     */
    maxRuntime: z
      .string()
      .min(1)
      .max(TASK_DURATION_MAX)
      .regex(TASK_DURATION_PATTERN)
      .nullable()
      .optional(),
    /**
     * Turn session-resume on or off for this schedule (DOR-1571). See
     * {@link TaskSchema.sticky}.
     */
    sticky: z.boolean().optional(),
    /**
     * Set true when this task reads mail, web pages or another app's text, or (a person only)
     * set it back to false (DOR-3969). See {@link TaskSchema.readsOutsideText}. An agent sending
     * `false` is refused.
     */
    readsOutsideText: z.boolean().optional(),
    /**
     * Change which runtime this task's runs execute on, or send `null` to clear
     * the override and go back to following the agent (DOR-1615). See
     * {@link CreateTaskRequestSchema.runtime}.
     */
    runtime: z.string().min(1).nullable().optional(),
    /**
     * Change the model this task's runs execute on, or `null` to clear it
     * (DOR-1347). See {@link TaskSchema.model} for why it is unvalidated.
     */
    model: z.string().min(1).nullable().optional(),
    /** Change the reasoning effort, or `null` to clear it. */
    effort: EffortLevelSchema.nullable().optional(),
    /**
     * Change which Claude account this task's runs start on, or `null` to go
     * back to following the agent (DOR-2384). Refused on a sticky schedule
     * whose conversation has already started (`STICKY_ACCOUNT_LOCKED`): one
     * conversation cannot change accounts. See {@link TaskSchema.account}.
     */
    account: z.string().min(1).nullable().optional(),
    /** Keep runs on this task's own account, or let them move (DOR-5097). See {@link TaskSchema.accountPinned}. */
    accountPinned: z.boolean().optional(),
    permissionMode: PermissionModeSchema.optional(),
    /** A requested mode for the approval card. This field grants nothing. */
    requestedPermissionMode: PermissionModeSchema.optional(),
    /** Requested task-scoped Claude Code rules. This field grants nothing. */
    requestedAllow: TaskPermissionRulesSchema.optional(),
    /** Task-scoped rules a person approved. Agents may never set this field. */
    approvedAllow: TaskPermissionRulesSchema.optional(),
    /** Explicit confirmation that the person chose more power than proposed. */
    acceptLooserThanRequested: z.literal(true).optional(),
    status: SettableTaskStatusSchema.optional(),
    approvalSurface: z.enum(['inbox', 'schedules', 'home']).optional(), // Audit context, never permission.
    /** Why this schedule should exist. See {@link CreateTaskRequestSchema}. */
    reason: z.string().optional(),
    /**
     * Put this schedule back on its package's own timing (DOR-2302).
     *
     * A schedule that came with an installed package takes a new `cron` or
     * `timezone` without its file changing: DorkOS keeps the person's timing
     * itself (see {@link TaskSchema.timingOverridden}). This clears it, both
     * halves at once. Its own field because `cron: null` already means "run on
     * demand"; sent together with `cron` or `timezone` the request is refused,
     * since the two ask for different timings.
     */
    resetTiming: z.literal(true).optional(),
    /**
     * The hash (`sha256:<base64url>`) of the prompt an approval card showed the
     * person, sent with its yes (DOR-3703, M4). The server attests the SKILL file
     * as the person's only while the file and the task's prompt both hash to it;
     * otherwise nothing is attested and the task's runs are capped. Only a
     * person may send it.
     */
    approvedPromptHash: z.string().min(1).optional(),
    /** Revision shown by the approval card; required when explicitly activating a task. */
    expectedApprovalRevision: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
  })
  .openapi('UpdateTaskRequest');

export type UpdateTaskRequest = z.infer<typeof UpdateTaskRequestSchema>;

/**
 * What "Try it once now" may send to `POST /api/tasks/:id/trigger` (DOR-4336): the mode the
 * person picked on the approval card. The run uses it or the trial's cap, whichever is stricter;
 * a pick never loosens a run. With none, the cap alone decides.
 */
export const TriggerTaskRequestSchema = z
  .object({
    permissionMode: z
      .string()
      .min(1)
      .optional()
      .describe('The mode picked on the approval card; the stricter of it and the cap runs.'),
  })
  .strict()
  .openapi('TriggerTaskRequest');

/** The body of a manual trigger. */
export type TriggerTaskRequest = z.infer<typeof TriggerTaskRequestSchema>;

/**
 * The query of `GET /api/tasks/runs`: the filters, and the page's `cursor` and
 * `limit` (DOR-4982). `offset` is refused by name: page with `cursor`.
 */
export const ListTaskRunsQuerySchema = z
  .object({
    scheduleId: z.string().optional(),
    status: TaskRunStatusSchema.optional(),
    cursor: pageCursorInput,
    limit: pageLimitInput(),
    offset: retiredPageParam('offset'),
  })
  .openapi('ListTaskRunsQuery');

export type ListTaskRunsQuery = z.infer<typeof ListTaskRunsQuerySchema>;

/** One page of task runs, newest first, and where the next one starts. */
export const TaskRunPageSchema = z
  .object({ runs: z.array(TaskRunSchema), nextCursor: nextCursorOutput })
  .openapi('TaskRunPage');

export type TaskRunPage = z.infer<typeof TaskRunPageSchema>;

// === Config PATCH Schemas ===

export const ConfigPatchRequestSchema = z
  .object({
    server: z
      .object({
        port: z.number().int().min(1024).max(65535).optional(),
        cwd: z.string().nullable().optional(),
      })
      .optional(),
    tunnel: z
      .object({
        enabled: z.boolean().optional(),
        domain: z.string().nullable().optional(),
        authtoken: z.string().nullable().optional(),
        auth: z.string().nullable().optional(),
      })
      .optional(),
    ui: z
      .object({
        theme: z.enum(['light', 'dark', 'system']).optional(),
      })
      .optional(),
  })
  .openapi('ConfigPatchRequest');

export type ConfigPatchRequest = z.infer<typeof ConfigPatchRequestSchema>;

/**
 * What `PATCH /api/config` answers with.
 *
 * `config` is the **curated snapshot**, not the stored file: the server projects
 * its config through the disclosure allowlist before answering, so no credential
 * ever rides a response body (DOR-1740). A stored secret shows up only as a
 * boolean `…Configured` sibling — `tunnel.authtokenConfigured` rather than
 * `tunnel.authtoken` — which says whether the write landed without saying what
 * landed.
 *
 * The `config` shape below documents the fields callers read most often, not
 * every field the snapshot carries; the authoritative list is
 * `CONFIG_DISCLOSURE` in the server's `config-disclosure.ts`.
 *
 * ## Why the tunnel flags are not spelled the way `GET /api/config` spells them
 *
 * That read answers `tunnel.tokenConfigured` and `tunnel.authEnabled`, and the
 * difference is deliberate rather than drift — do not "fix" either into the
 * other. `GET` reports what a tunnel START WOULD USE, so it ORs the stored value
 * with the environment (`NGROK_AUTHTOKEN`, `TUNNEL_AUTH`) and answers the
 * effective question a settings screen has to ask. These flags come off the
 * disclosure projection, which only ever looks at the STORED config, so
 * `authtokenConfigured` means "there is a token in `config.json`" and nothing
 * more. Two different questions, so two different names: an install with the
 * env variable set and nothing stored answers `true` on one and `false` on the
 * other, and both are correct.
 */
export const ConfigPatchResponseSchema = z
  .object({
    success: z.boolean(),
    config: z.object({
      version: z.literal(1),
      server: z.object({ port: z.number(), cwd: z.string().nullable() }),
      tunnel: z.object({
        enabled: z.boolean(),
        domain: z.string().nullable(),
        /** Whether an ngrok authtoken is stored. The token itself never ships. */
        authtokenConfigured: z.boolean(),
        /** Whether tunnel sign-in credentials are stored. The value never ships. */
        authConfigured: z.boolean(),
      }),
      ui: z.object({ theme: z.enum(['light', 'dark', 'system']) }),
    }),
    warnings: z.array(z.string()).optional(),
  })
  .openapi('ConfigPatchResponse');

export type ConfigPatchResponse = z.infer<typeof ConfigPatchResponseSchema>;

// === Upload Schemas ===

export const UploadResultSchema = z
  .object({
    originalName: z.string(),
    savedPath: z.string(),
    filename: z.string(),
    size: z.number().int().nonnegative(),
    mimeType: z.string(),
  })
  .openapi('UploadResult');

export type UploadResult = z.infer<typeof UploadResultSchema>;

export const UploadResponseSchema = z
  .object({
    uploads: z.array(UploadResultSchema),
  })
  .openapi('UploadResponse');

export type UploadResponse = z.infer<typeof UploadResponseSchema>;

export const UploadProgressSchema = z.object({
  loaded: z.number(),
  total: z.number(),
  percentage: z.number(),
});

export type UploadProgress = z.infer<typeof UploadProgressSchema>;

// === UI Control Schemas ===

/**
 * A media source for the byte-backed canvas variants — `image`, `pdf`, `model3d`,
 * `audio`, `video`, and `csv`: an `https://` (or `http://`) URL, a `data:` URI, or
 * a local file path (absolute or session-relative). Local paths are resolved within
 * and confined to the session's working directory and streamed by the server's
 * raw-file route, which serves only the extensions in its media allowlist (images,
 * PDF, 3D models, audio, and video; CSV loads over the text-content route).
 */
const CanvasMediaSrcSchema = z.string().min(1);

/**
 * Content that can be rendered in the agent-controlled canvas panel.
 * Discriminated on `type` — note each variant's payload key differs:
 * - `{ type: 'markdown', content: string, title?, sourcePath? }` — markdown text goes in `content`; `sourcePath` makes it an editable, file-backed surface
 * - `{ type: 'url', url: string, title? }` — renders in the embedded browser (same renderer as `browser`), with navigation chrome and origin isolation
 * - `{ type: 'json', data: unknown, title? }`
 * - `{ type: 'image', src: string, title?, alt? }` — `src` is an https URL, a `data:` URI, or a local file path
 * - `{ type: 'pdf', src: string, title? }` — `src` follows the same rules as `image`
 * - `{ type: 'audio', src: string, title? }` — HTML5 `<audio>`; `src` follows the same rules as `image`
 * - `{ type: 'video', src: string, title? }` — HTML5 `<video>`; `src` follows the same rules as `image`
 * - `{ type: 'widget', definition: WidgetDocument, title? }` — a Tier-1 generative-UI widget
 */
export const UiCanvasContentSchema = z
  .discriminatedUnion('type', [
    z.object({
      type: z.literal('url'),
      url: z.string().url(),
      title: z.string().optional(),
    }),
    z.object({
      type: z.literal('markdown'),
      content: z.string(),
      title: z.string().optional(),
      /**
       * Path of the file this markdown was read from, when the agent opened a
       * file (vs. generating the content inline). Workspace-relative or absolute;
       * the server resolves and confines it to the session's working directory on
       * write. Its presence is what makes the canvas an editable, file-backed
       * surface — edits save back to this path. Absent ⇒ read-only (no save
       * sink, so no edit affordance). See the canvas file-backed editing ADR.
       */
      sourcePath: z.string().optional(),
    }),
    z.object({
      type: z.literal('json'),
      data: z.unknown(),
      title: z.string().optional(),
    }),
    z.object({
      type: z.literal('image'),
      /** Image source: https URL, `data:` URI, or a local (cwd-confined) file path. */
      src: CanvasMediaSrcSchema,
      title: z.string().optional(),
      /** Accessible description of the image. */
      alt: z.string().optional(),
    }),
    z.object({
      type: z.literal('pdf'),
      /** PDF source: https URL, `data:` URI, or a local (cwd-confined) file path. */
      src: CanvasMediaSrcSchema,
      title: z.string().optional(),
    }),
    z.object({
      type: z.literal('widget'),
      /**
       * A Tier-1 widget document. Typed here but validated on the client
       * against `WidgetDocumentSchema` — the same posture as the fence path and
       * the `json` variant's `data`. The server does not structurally validate
       * agent-authored widget JSON; an invalid definition degrades to the D5
       * error card client-side. A value import of `WidgetDocumentSchema` here
       * would also form a load-time cycle (`ui-widget` imports `UiCommandSchema`
       * from this module). `z.custom` carries no structure for the OpenAPI
       * walker, so it declares an explicit `object` type for spec generation.
       */
      definition: z.custom<WidgetDocument>().openapi({ type: 'object' }),
      title: z.string().optional(),
    }),
    z.object({
      type: z.literal('mcp_app'),
      /** MCP server that owns the `ui://` resource — scopes the server-side fetch. */
      serverName: z.string(),
      /** The `ui://` resource URI to fetch and render in the sandboxed app frame. */
      uri: z.string(),
      title: z.string().optional(),
    }),
    z.object({
      type: z.literal('file'),
      /**
       * Path of the file this viewer reads and edits. Workspace-relative or
       * absolute; the server resolves and confines it to the session's working
       * directory. The content is loaded client-side via the file-service
       * (`readFileContent`), so — unlike the `markdown` variant — no bytes travel
       * in the command. Markdown files render in the rich editor (Blintz); every
       * other text/code file renders in CodeMirror.
       */
      sourcePath: z.string(),
      /** CodeMirror language hint (e.g. `typescript`); auto-detected from the extension when absent. */
      language: z.string().optional(),
      /** When `true`, the viewer opens without an edit affordance. Defaults to read-only-until-toggled. */
      readOnly: z.boolean().optional(),
      title: z.string().optional(),
    }),
    z.object({
      type: z.literal('model3d'),
      /** 3D model source: https URL, `data:` URI, or a local (cwd-confined) file path (glTF/GLB/STL/OBJ/3MF/PLY/FBX/DAE). */
      src: CanvasMediaSrcSchema,
      title: z.string().optional(),
    }),
    z.object({
      type: z.literal('audio'),
      /** Audio source: https URL, `data:` URI, or a local (cwd-confined) file path. Streamed via the raw route with HTTP Range for seeking. */
      src: CanvasMediaSrcSchema,
      title: z.string().optional(),
    }),
    z.object({
      type: z.literal('video'),
      /** Video source: https URL, `data:` URI, or a local (cwd-confined) file path. Streamed via the raw route with HTTP Range for seeking. */
      src: CanvasMediaSrcSchema,
      title: z.string().optional(),
    }),
    z.object({
      type: z.literal('csv'),
      /** CSV source: https URL, `data:` URI, or a local (cwd-confined) file path. */
      src: CanvasMediaSrcSchema,
      title: z.string().optional(),
    }),
    z.object({
      type: z.literal('browser'),
      /**
       * The page to open in the embedded browser (DOR-216). One of:
       * - an external `https://` / `http://` URL (rendered directly; falls back
       *   to "open in system browser" when the site refuses framing),
       * - a `localhost`/`127.0.0.1` dev-server URL (routed through the localhost
       *   reverse-proxy so it can be framed), or
       * - a local file path within the session cwd (routed through the signed
       *   static-serve route so relative assets resolve).
       *
       * Local and dev-server content renders in an opaque-origin sandbox (no
       * `allow-same-origin`) per ADR 260708-185519 — it can never call `/api/*`
       * as the user.
       */
      url: z.string().min(1),
      title: z.string().optional(),
    }),
    z.object({
      type: z.literal('diff'),
      /**
       * Path of the file whose agent edits this diff reviews. Workspace-relative
       * or absolute; the server resolves and confines it to the session's working
       * directory. No bytes travel in the command — the diff renderer loads the
       * pre-edit `baseline` and the `current` disk content itself (mirroring the
       * `file` variant), then shows a per-hunk accept/reject surface. The diff
       * base is the session's pre-edit snapshot of this path, not git HEAD (see
       * the diff-base ADR).
       */
      sourcePath: z.string().min(1),
      /**
       * Optional hint for which diff surface to render — the text (CodeMirror
       * merge) or image (2-up/swipe/onion-skin) view. Resolved from the viewer
       * registry ({@link import('./viewer-registry').diffMediaKindForPath}) when
       * absent, so the agent never needs to know a file's media type.
       */
      mediaKind: z.enum(['text', 'image']).optional(),
      title: z.string().optional(),
    }),
  ])
  .openapi('UiCanvasContent');

export type UiCanvasContent = z.infer<typeof UiCanvasContentSchema>;

/** Identifies a named panel in the DorkOS UI. */
export const UiPanelIdSchema = z
  .enum(['settings', 'tasks', 'relay', 'picker'])
  .openapi('UiPanelId');

export type UiPanelId = z.infer<typeof UiPanelIdSchema>;

/** Severity level for agent-emitted toast notifications. */
export const UiToastLevelSchema = z
  .enum(['success', 'error', 'info', 'warning'])
  .openapi('UiToastLevel');

export type UiToastLevel = z.infer<typeof UiToastLevelSchema>;

/** The canonical celebration styles the `celebrate` command can fire. */
export const CELEBRATION_KINDS = [
  'burst',
  'fireworks',
  'cannons',
  'emoji',
  'rain',
  'stars',
] as const;

/**
 * Synonym → canonical celebration kind. Lets agents reach for natural
 * vocabulary ("explosion", "party", "confetti") and still land on a real kind.
 * Every unrecognized string collapses to `burst` in the preprocess below, so
 * this map only needs the memorable aliases worth steering.
 */
const CELEBRATION_KIND_SYNONYMS: Record<string, (typeof CELEBRATION_KINDS)[number]> = {
  burst: 'burst',
  confetti: 'burst',
  pop: 'burst',
  party: 'burst',
  fireworks: 'fireworks',
  firework: 'fireworks',
  fireshow: 'fireworks',
  cannons: 'cannons',
  cannon: 'cannons',
  crossfire: 'cannons',
  emoji: 'emoji',
  emojis: 'emoji',
  rain: 'rain',
  drizzle: 'rain',
  shower: 'rain',
  stars: 'stars',
  star: 'stars',
  sparkle: 'stars',
};

/**
 * Celebration kind, tolerant by design: a recognized synonym maps to its
 * canonical kind and anything else (including a typo or an invented style)
 * falls back to `burst` instead of failing validation — a celebration should
 * never be the thing that rejects an otherwise-valid command. Non-strings pass
 * through so `.optional()` still sees `undefined` as absent.
 */
export const CelebrationKindSchema = z
  .preprocess((value) => {
    if (typeof value !== 'string') return value;
    return CELEBRATION_KIND_SYNONYMS[value.trim().toLowerCase()] ?? 'burst';
  }, z.enum(CELEBRATION_KINDS))
  .openapi('CelebrationKind');

export type CelebrationKind = z.infer<typeof CelebrationKindSchema>;

/**
 * Where a canvas verb lands, when that is not the window the agent is talking
 * through (spec `canvas-agent-seat` §9).
 *
 * **Optional everywhere and additive by construction**: absent means exactly
 * what it always meant — a room turn writes to the room it is answering in, and
 * a one-on-one turn writes to that session's own canvas. Naming a room puts the
 * document on THAT room's shared table instead, and the agent has to be a
 * member of it: a room it is not in answers the same "no such room" a room that
 * does not exist answers, so a room id is never something to probe with.
 *
 * It rides the six CANVAS verbs and nothing else. The other fifteen actions are
 * imperatives to one window — a toast, a panel, the command palette — and a
 * room has no window to push them to.
 */
export const UiCommandTargetSchema = z
  .object({
    roomId: z.string().min(1).describe('The room id to put this on. You must be a member of it.'),
  })
  .openapi('UiCommandTarget');

/** Where a canvas verb lands. See {@link UiCommandTargetSchema}. */
export type UiCommandTarget = z.infer<typeof UiCommandTargetSchema>;

/**
 * A command issued by an agent to mutate the DorkOS client UI.
 * Discriminated on `action` — 21 variants covering panels, sidebar, canvas,
 * PIP, file/terminal/browser opening, notifications, theme, scroll, agent
 * switching, shape switching, command palette, and celebration.
 *
 * The six CANVAS variants additionally take {@link UiCommandTargetSchema}, which
 * names a room to put the document on instead of this window.
 */
export const UiCommandSchema = z
  .discriminatedUnion('action', [
    // Panel commands
    z.object({ action: z.literal('open_panel'), panel: UiPanelIdSchema }),
    z.object({ action: z.literal('close_panel'), panel: UiPanelIdSchema }),
    z.object({ action: z.literal('toggle_panel'), panel: UiPanelIdSchema }),

    // Sidebar commands
    z.object({ action: z.literal('open_sidebar') }),
    z.object({ action: z.literal('close_sidebar') }),

    // Canvas commands
    z.object({
      action: z.literal('open_canvas'),
      channel: CanvasChannelDeclarationSchema.optional(),
      content: UiCanvasContentSchema.optional(),
      preferredWidth: z.number().min(20).max(80).optional(),
      target: UiCommandTargetSchema.optional(),
    }),
    z.object({
      action: z.literal('update_canvas'),
      content: UiCanvasContentSchema,
      /**
       * Which document to replace, when the surface has more than one and no
       * shared idea of an active one — that is, in a room.
       *
       * **Additive, and absent means exactly what it always meant.** A session
       * has one active document and ignores this when it is absent, which is
       * today's behaviour unchanged; passing one acts on that document instead,
       * which is an improvement on the session surface too. In a ROOM there is no
       * shared active document by design (nothing steals anyone's tab), so
       * leaving it out means "the last document YOU opened here" and there is a
       * plain refusal when you have none. Naming somebody else's document is how
       * you act on it (spec `room-canvas` §5.6).
       */
      documentId: z.string().optional(),
      target: UiCommandTargetSchema.optional(),
    }),
    z.object({
      action: z.literal('close_canvas'),
      /** Which document to close. Same rule as `update_canvas`'s. */
      documentId: z.string().optional(),
      target: UiCommandTargetSchema.optional(),
    }),

    // PIP (floating panel)
    z.object({
      /**
       * Pop the session's NEWEST inline `dorkos-ui` widget into the floating
       * picture-in-picture panel (a bottom sheet on phones). The panel follows
       * the live fence, so the agent must emit the widget fence in a message
       * BEFORE calling this — each subsequent re-emit of the fence updates the
       * PIP in place.
       */
      action: z.literal('open_pip'),
      title: z.string().optional(),
    }),
    z.object({ action: z.literal('close_pip') }),

    z.object({
      action: z.literal('open_file'),
      channel: CanvasChannelDeclarationSchema.optional(),
      /**
       * Path of the file to open in the canvas. Workspace-relative or absolute;
       * resolved and confined to the session's working directory. The client
       * picks the viewer (CodeMirror / image / PDF / 3D / CSV / Blintz) from the
       * mime→viewer registry and opens it as a new canvas document.
       */
      sourcePath: z.string().min(1),
      target: UiCommandTargetSchema.optional(),
    }),
    z.object({
      action: z.literal('open_diff'),
      channel: CanvasChannelDeclarationSchema.optional(),
      /**
       * Path of the file whose agent edits to review. Workspace-relative or
       * absolute; resolved and confined to the session's working directory. Opens
       * (or refreshes) a `diff` canvas document showing what changed since the
       * session's pre-edit snapshot, with per-hunk accept/reject. Deduped by path
       * — a repeated open re-activates the existing diff document.
       */
      sourcePath: z.string().min(1),
      target: UiCommandTargetSchema.optional(),
    }),
    z.object({
      action: z.literal('open_terminal'),
      /**
       * Optional working-directory hint. The terminal always spawns in the
       * attached session's worktree (PTY creation is client-driven), so this is
       * advisory only — the client opens/focuses the Terminal tab and does not
       * spawn a second shell for a mismatching cwd.
       */
      cwd: z.string().optional(),
    }),
    z.object({
      action: z.literal('browser_navigate'),
      channel: CanvasChannelDeclarationSchema.optional(),
      /**
       * The page to open in the embedded browser: an external URL, a
       * `localhost` dev-server URL, or a local (cwd-confined) file path. Opens
       * as a new browser canvas document (dedup by URL); relative-asset
       * resolution and origin isolation are handled by the browser renderer.
       */
      url: z.string().min(1),
      target: UiCommandTargetSchema.optional(),
    }),

    // Notification
    z.object({
      action: z.literal('show_toast'),
      message: z.string().max(500),
      level: UiToastLevelSchema.default('info'),
      description: z.string().max(1000).optional(),
    }),

    // Theme
    z.object({
      action: z.literal('set_theme'),
      theme: z.enum(['light', 'dark']),
    }),

    // Scroll
    z.object({
      action: z.literal('scroll_to_message'),
      messageId: z.string().optional(),
    }),

    // Agent switching
    z.object({
      action: z.literal('switch_agent'),
      cwd: z.string(),
    }),

    // Shape switching
    z.object({
      action: z.literal('apply_layout'),
      /**
       * Installed Shape name to apply. The client resolves its manifest
       * server-side (via the apply-shape flow), which owns layout resolution,
       * connection prompts, and per-piece degradation — inlining a raw layout
       * would duplicate the manifest and skip that handling.
       */
      shape: z.string().min(1),
    }),

    // Command palette
    z.object({ action: z.literal('open_command_palette') }),

    // Celebration
    z.object({
      action: z.literal('celebrate'),
      /**
       * The celebration style. Omit for the default `burst`. Tolerant of
       * unknown values — anything unrecognized falls back to `burst` rather than
       * rejecting the whole command (Postel's law, matching the widget coercers).
       */
      kind: CelebrationKindSchema.optional(),
      /**
       * The glyph thrown by the `emoji` kind (e.g. "🏆", "❤️", "😂"). Ignored by
       * every other kind. Defaults to "🎉" when the kind is `emoji` and this is
       * omitted. Capped at 8 chars so a stray sentence can't become a particle.
       */
      emoji: z.string().min(1).max(8).optional(),
    }),
  ])
  .openapi('UiCommand');

export type UiCommand = z.infer<typeof UiCommandSchema>;

/**
 * What one {@link UiCommand} action costs a person if an agent issues it with
 * nobody asked.
 *
 * - `client-only` — it moves pixels in the cockpit the person is already looking
 *   at. Nothing is written, nothing is scheduled, and closing the tab undoes it.
 * - `reaches-the-machine` — it leaves the browser: it calls a mutating DorkOS
 *   API, writes to disk, or arms work that runs later.
 */
export type UiCommandReach = 'client-only' | 'reaches-the-machine';

/**
 * Every UI command's reach, and therefore whether an agent may issue it without
 * an approval card (DOR-625).
 *
 * ## Why this exists as a table and not a list of exceptions
 *
 * `control_ui` is one MCP tool carrying 22 different effects, and the interactive
 * gate (`services/runtimes/claude-code/messaging/interactive-handlers.ts`)
 * auto-allows tools by NAME. So a single tool-level "safe" verdict had to cover
 * all 22 at once, and it did: the tool was auto-allowed under the comment "pure
 * client-side UI mutations, no system access". `apply_layout` is not that. The
 * client answers it by POSTing `/api/shapes/:name/applications`, and what that touches is
 * a person's disk and configuration, not just pixels: it writes a `SKILL.md` into
 * their skills root for each schedule the Shape declares, records a receipt under
 * the DorkOS home naming what it wrote, rewrites `ui.shapes.active` in
 * `~/.dork/config.json`, creates, rebinds and DELETES the scheduled tasks its own
 * receipt claims, and enables and disables extensions (which the client remounts
 * live). None of that is a pixel, and in plain `default` mode nobody was asked.
 *
 * What it does NOT do, despite the claim this comment carried until DOR-1713:
 * stand up an unattended job running with prompts off. `clampSchedulePermissionMode`
 * downgrades a manifest's `bypassPermissions` to `acceptEdits` (DOR-607), a
 * schedule is created enabled only if the manifest asked AND its agent already
 * exists, and `resolveFileArmStatus` parks the row at `pending_approval` on first
 * sighting, so nothing fires before a person approves it (DOR-1486). The reason to
 * ask is the writing, rewiring and deleting — which is plenty.
 *
 * The table lives HERE, in the same file as the union, because the failure mode
 * is a new action added without anyone thinking about the gate. Being a
 * `Record` over `UiCommand['action']` makes that a `tsc` error in the file you are
 * already editing: you cannot add a variant above without classifying it below.
 * That is the same closed-end trick `resolveModeDecision` uses with its `never`
 * arm, and it is why this is a total map rather than a set of the dangerous ones.
 *
 * **When you add an action, `reaches-the-machine` is the default answer.** Choose
 * `client-only` only when the client's handler for it touches nothing but local UI
 * state; if it calls anything on the Transport, it is not client-only.
 */
export const UI_COMMAND_REACH: Record<UiCommand['action'], UiCommandReach> = {
  // Panels, sidebar, canvas, PIP, palette, theme, scroll, toast, confetti: all of
  // this is Zustand state and DOM in the tab the person is looking at.
  open_panel: 'client-only',
  close_panel: 'client-only',
  toggle_panel: 'client-only',
  open_sidebar: 'client-only',
  close_sidebar: 'client-only',
  open_canvas: 'client-only',
  update_canvas: 'client-only',
  close_canvas: 'client-only',
  open_pip: 'client-only',
  close_pip: 'client-only',
  show_toast: 'client-only',
  set_theme: 'client-only',
  scroll_to_message: 'client-only',
  open_command_palette: 'client-only',
  celebrate: 'client-only',
  // Reads, and only of things the agent can already reach. `open_file` and
  // `open_diff` render a file the agent could have `Read`; `browser_navigate`
  // opens a page it could have fetched; `open_terminal` reveals a shell for the
  // PERSON in the session's own worktree, which the agent cannot type into.
  // Putting a card in front of these would train people to dismiss cards.
  open_file: 'client-only',
  open_diff: 'client-only',
  open_terminal: 'client-only',
  browser_navigate: 'client-only',
  // Navigation: it re-points the cockpit at another working directory and
  // refetches. Nothing is written and the person sees it happen.
  switch_agent: 'client-only',
  // The one that leaves the browser. See the TSDoc above.
  apply_layout: 'reaches-the-machine',
};

/**
 * Payload of an agent-issued UI command (the `control_ui` MCP tool).
 *
 * Typeless like the other event payloads (e.g. {@link MemoryRecallEventSchema}):
 * the `type: 'ui_command'` discriminant lives on the enclosing event, so this is
 * reused as the `data` shape of the runtime `StreamEvent` and spread into the
 * `ui_command` member of the runtime-neutral `SessionEvent` contract
 * (`{ seq, type: 'ui_command', command }`).
 */
export const UiCommandEventSchema = z
  .object({
    command: UiCommandSchema,
    /**
     * Where a room turn's canvas command already landed — **server-side data the
     * client never reads** (spec `room-canvas` §5.2).
     *
     * A `ui_command` reaches the session projector from three producers, and only
     * one of them is a tool handler that can answer the model synchronously. The
     * claude-code `control_ui` handler calls `RoomCanvasService.apply` itself and
     * stamps the event with what it wrote; the room turn's collector applies
     * every UNSTAMPED `ui_command` it sees, which is how codex and the scripted
     * test-mode runtime reach the same writer. **The stamp is the dedupe, and it
     * is the whole of it** — without it every claude-code operation would apply
     * twice.
     *
     * `executeUiCommand` takes the `command` and nothing else, and a client-side
     * read of this field is pinned as a failure by a test. It exists for one
     * server-side decision and has no meaning anywhere else.
     */
    applied: z
      .object({
        documentId: z.string().min(1),
        rev: z.number().int().nonnegative(),
      })
      .optional(),
  })
  .openapi('UiCommandEvent');

export type UiCommandEvent = z.infer<typeof UiCommandEventSchema>;

export { UiStateSchema, type UiState } from './ui-state-schema.js';

/**
 * One document on a session's canvas, as `get_ui_state` lists it.
 *
 * The same five keys `rooms.read_canvas` answers with — `id`, `type`, `title`,
 * `author`, `pinned` — so an agent reading a room's table and its own session's
 * parses one thing. It adds exactly one: `active`, set on at most one document
 * per view. The room arm does not and must not, because a room has no shared
 * active document by design — nothing steals anyone's tab.
 */
export const UiStateReportDocumentSchema = z
  .object({
    /** The document id, which `read_canvas_document` takes. */
    id: z.string().min(1),
    /** Its content type — `file`, `diff`, `browser`, and so on. */
    type: z.string().min(1),
    /** What the tab is called. */
    title: z.string(),
    /** Who put it there. */
    author: z.string().min(1),
    /** Pinned documents sort first and are never evicted. */
    pinned: z.boolean(),
    /** Whether this is the front document of its view. At most one per view. */
    active: z.boolean(),
  })
  .openapi('UiStateReportDocument');

/** One document on a session's canvas, as `get_ui_state` lists it. */
export type UiStateReportDocument = z.infer<typeof UiStateReportDocumentSchema>;

/**
 * What `get_ui_state` ANSWERS with for a session — the client's panels, sidebar
 * and agent, plus the server's own reading of the canvas (spec
 * `canvas-agent-seat` §1.7).
 *
 * **Composed server-side and never parsed from a client**, which is why it can
 * carry the real table where {@link UiStateSchema} carried one content type. The
 * agent's answer to "what is on the canvas" used to be a guess about a copy in
 * one browser; it is now a read of the rows every window is drawing from.
 */
export const UiStateReportSchema = z
  .object({
    canvas: z.object({
      /**
       * Whether there is anything on the canvas at all — `documents.length > 0`.
       *
       * **Not "is the pane open in the window"**, which is what the retired
       * `UiState.canvas.open` meant: that was one browser's report of its own
       * layout, and the answer changed depending on which window had spoken
       * last. The table is the same for every window, so this one is too.
       */
      open: z.boolean(),
      /**
       * Live readers of this session's stream right now.
       *
       * Windows, not people: one person with two tabs counts twice, and an agent
       * counts zero because agents do not subscribe. `0` means nobody is looking.
       */
      viewers: z.number().int().nonnegative(),
      /** What is on the canvas, pinned first then most recently active. */
      documents: z.array(UiStateReportDocumentSchema),
      /** How many documents that is. */
      count: z.number().int().nonnegative(),
    }),
    panels: UiStateSchema.shape.panels,
    sidebar: UiStateSchema.shape.sidebar,
    agent: UiStateSchema.shape.agent,
  })
  .openapi('UiStateReport');

/** What `get_ui_state` answers with for a session. See {@link UiStateReportSchema}. */
export type UiStateReport = z.infer<typeof UiStateReportSchema>;

// === DevTools Bridge capture (DOR-213) ===
//
// The workbench embedded browser (DOR-216) renders a preview in an opaque-origin
// sandbox. An injected in-page shim captures that page's console + network and
// posts it to the DorkOS client (window.parent, never `/api/*`); the client — the
// only credentialed, same-origin party — forwards it here via
// `POST /api/sessions/:id/devtools/ingest`. These schemas validate that wire
// batch. The read tools that expose the buffer to the agent land in a follow-up.

/** Console severity captured from the preview's wrapped `console.*` calls. */
export const DevtoolsConsoleLevelSchema = z
  .enum(['log', 'info', 'warn', 'error', 'debug'])
  .openapi('DevtoolsConsoleLevel');

export type DevtoolsConsoleLevel = z.infer<typeof DevtoolsConsoleLevelSchema>;

/**
 * Serialized-size cap (in JSON characters) for one console entry's `args`.
 * The `args` elements are `unknown`, so field-level `.max()` caps alone cannot
 * bound them — without this, a hand-crafted batch bypassing the shim's own caps
 * could park ~1 MB per entry in the server ring. Together with the `text` and
 * `stack` string caps, a whole serialized entry is bounded to ~56 KB.
 */
export const DEVTOOLS_ARGS_MAX_CHARS = 16_384;

/**
 * A single captured console line (or an uncaught error / unhandled rejection,
 * both recorded at `error` level). `text` is the joined, size-capped rendering
 * the shim produced; `args` carries the structured-clone-safe, depth-capped
 * serialization of the original arguments; `stack` is present for errors.
 */
export const DevtoolsConsoleEntrySchema = z
  .object({
    level: DevtoolsConsoleLevelSchema,
    text: z.string().max(20_000),
    args: z.array(z.unknown()).max(50).optional(),
    stack: z.string().max(20_000).optional(),
    /** Epoch ms when the line was emitted in the page. */
    timestamp: z.number(),
    /** `filename:line:col` for an uncaught error, when the runtime provided it. */
    source: z.string().max(2_048).optional(),
  })
  .superRefine((entry, ctx) => {
    // Byte-bound the open-shaped `args` (the body already passed JSON.parse, so
    // stringify cannot recurse or throw here). A well-behaved shim never trips
    // this; it exists to reject hand-crafted oversized batches. The ingest route
    // maps this issue (by its message) to a 413 alongside the count caps.
    if (entry.args !== undefined && JSON.stringify(entry.args).length > DEVTOOLS_ARGS_MAX_CHARS) {
      ctx.addIssue({
        code: 'custom',
        message: `args exceed the serialized size cap (${DEVTOOLS_ARGS_MAX_CHARS} chars)`,
        path: ['args'],
      });
    }
  })
  .openapi('DevtoolsConsoleEntry');

export type DevtoolsConsoleEntry = z.infer<typeof DevtoolsConsoleEntrySchema>;

/**
 * A single captured `fetch`/XHR request. Bodies are never captured in v1 (size +
 * secret-leak surface); `responseSize` is the `content-length` header when the
 * server sent one.
 */
export const DevtoolsNetworkEntrySchema = z
  .object({
    method: z.string().max(16),
    url: z.string().max(2_048),
    status: z.number(),
    ok: z.boolean(),
    durationMs: z.number(),
    responseSize: z.number().optional(),
    /** Epoch ms when the request started in the page. */
    timestamp: z.number(),
    initiator: z.enum(['fetch', 'xhr']).optional(),
  })
  .openapi('DevtoolsNetworkEntry');

export type DevtoolsNetworkEntry = z.infer<typeof DevtoolsNetworkEntrySchema>;

/**
 * Per-batch entry caps. A batch that exceeds either is rejected with `413` (not a
 * generic `400`) so an oversized relay is a distinct, debuggable outcome. The
 * shim caps its own outbound batch to these same numbers, so a well-behaved
 * preview never trips the limit.
 */
export const DEVTOOLS_CONSOLE_BATCH_MAX = 500;
export const DEVTOOLS_NETWORK_BATCH_MAX = 200;

/**
 * Size cap (in data-URL characters) for one ingested screenshot — ~675 KB of
 * decoded PNG. Sized to fit the server's 1 MB JSON body limit with envelope
 * headroom. The shim caps its render dimensions (long edge ≤ 1568 px, the
 * sweet spot for model vision) and downscale-retries once when a render still
 * exceeds this, so a well-behaved preview rarely trips it — the cap exists so
 * a hostile page cannot POST an unbounded "screenshot" into server memory.
 */
export const DEVTOOLS_SCREENSHOT_MAX_CHARS = 900_000;

/**
 * The outcome of one `browser_screenshot` capture round-trip, relayed by the
 * client from the in-page shim. Exactly one of `dataUrl` (success) or `error`
 * (the shim could not rasterize — e.g. the page's CSP blocked the rasterizer)
 * is expected; `requestId` ties the result back to the awaiting tool call.
 */
export const DevtoolsScreenshotResultSchema = z
  .object({
    requestId: z.string().max(128),
    dataUrl: z.string().max(DEVTOOLS_SCREENSHOT_MAX_CHARS).optional(),
    error: z.string().max(2_048).optional(),
  })
  .openapi('DevtoolsScreenshotResult');

export type DevtoolsScreenshotResult = z.infer<typeof DevtoolsScreenshotResultSchema>;

/**
 * The ingest batch the DorkOS client posts to
 * `POST /api/sessions/:id/devtools/ingest`. `seq` is the shim's monotonic
 * counter (lets the buffer detect gaps); `reset` marks a navigation boundary
 * (the preview navigated, so the prior page's console/network is cleared before
 * these append); `screenshot` carries a capture round-trip result (success or
 * shim-side error) tagged with its `requestId`.
 */
export const DevtoolsIngestSchema = z
  .object({
    /** Host recording admission; never supplied by the injected page shim. */
    recordingStart: z
      .object({
        requestId: z.string().min(1).max(128),
        recordingId: z.string().min(1).max(128),
        phase: z.enum(['reserved', 'started']),
        ok: z.boolean(),
        error: z.string().max(2_048).optional(),
      })
      .strict()
      .optional(),
    hostOutcome: z.enum(['host', 'page-reported']).optional(),
    bridgeGeneration: z.string().min(1).max(128).optional(),
    documentId: z.string().max(256).optional(),
    logicalUrl: z.string().max(2_048).optional(),
    seq: z.number(),
    dropped: z.boolean().optional(),
    reset: z.boolean().optional(),
    console: z.array(DevtoolsConsoleEntrySchema).max(DEVTOOLS_CONSOLE_BATCH_MAX),
    network: z.array(DevtoolsNetworkEntrySchema).max(DEVTOOLS_NETWORK_BATCH_MAX),
    screenshot: DevtoolsScreenshotResultSchema.optional(),
    /**
     * The window claiming, or releasing, the driver seat for `documentId`.
     *
     * `true` means "this window is showing this page right now"; `false` means it
     * stopped. The server pairs it with the caller's `X-Client-Id` and keeps one
     * row per (window, page), so exactly one window is ever addressed by a
     * driving command. Absent on an ordinary capture batch, which claims nothing.
     */
    active: z.boolean().optional(),
    /**
     * Whether this claim is an ACTIVATION or a keep-alive (spec
     * `canvas-agent-seat` §2.2).
     *
     * `true` means a person brought this browser document to the front in this
     * window, and the seat moves here. `false` means the window is saying it is
     * still showing the same page on its refresh beat, which refreshes the row's
     * clock and moves nothing. Every window running this bundle sends one or the
     * other.
     *
     * **Absent is neither**, and the server spends it in exactly one place: a
     * window it has not heard from takes the seat on its first claim, because
     * that is what every claim meant before this field existed. Anything a
     * window says about a page it is already holding is read as a keep-alive —
     * a bundle too old to have the field sends an identical body on its beat and
     * on an activation, so believing it would let a tab left open across an
     * upgrade take the seat back every 15 s from the window somebody had just
     * activated, and never give it back.
     */
    activation: z.boolean().optional(),
    /**
     * Whether the in-page shim ever handshook with this window for `documentId`.
     *
     * A page DorkOS serves or proxies carries the shim and answers `hello`; a
     * page framed straight from the internet does not. Carried on the claim so a
     * driving tool can say "that page is open but DorkOS is not instrumenting it"
     * at once, instead of waiting out a timeout nothing was ever going to answer.
     */
    instrumented: z.boolean().optional(),
  })
  .openapi('DevtoolsIngest');

export type DevtoolsIngest = z.infer<typeof DevtoolsIngestSchema>;

/**
 * How one driving command names the single element it acts on.
 *
 * Exactly one of the three routes must be given, which is a rule the tool layer
 * enforces with a sentence rather than a schema: a union here would answer a
 * two-route call with a parser dump instead of "name the element one way".
 * `nth` disambiguates several matches; without it, several matches is a refusal.
 */
export const BrowserTargetSchema = z
  .object({
    role: z.string().max(64).optional(),
    name: z.string().max(512).optional(),
    text: z.string().max(512).optional(),
    selector: z.string().max(512).optional(),
    nth: z.number().int().min(0).max(999).optional(),
  })
  .openapi('BrowserTarget');

export type BrowserTarget = z.infer<typeof BrowserTargetSchema>;

/**
 * One action for the in-page shim to perform, discriminated on `action`.
 *
 * The server composes it from a tool call and the client hands it to the shim
 * verbatim; the shim answers exactly one {@link DevtoolsActionResultSchema} for
 * the request id it came with. Every verb is bounded: the waits carry their own
 * `timeoutMs`, and the reads carry their own character budget.
 */
export const BrowserActCommandSchema = z
  .discriminatedUnion('action', [
    z.object({ action: z.literal('click'), target: BrowserTargetSchema }),
    z.object({
      action: z.literal('type'),
      target: BrowserTargetSchema.optional(),
      text: z.string().max(10_000),
      clear: z.boolean().optional(),
      submit: z.boolean().optional(),
    }),
    z.object({ action: z.literal('press'), key: z.string().max(64) }),
    z.object({
      action: z.literal('scroll'),
      target: BrowserTargetSchema.optional(),
      by: z.number().optional(),
      to: z.enum(['top', 'bottom']).optional(),
    }),
    z.object({
      action: z.literal('wait_for'),
      text: z.string().max(512).optional(),
      selector: z.string().max(512).optional(),
      gone: z.boolean().optional(),
      fetchIdle: z.boolean().optional(),
      timeoutMs: z.number().int().positive().max(10_000),
    }),
    z.object({
      action: z.literal('read_page'),
      selector: z.string().max(512).optional(),
      maxChars: z.number().int().positive().max(65_536),
    }),
  ])
  .openapi('BrowserActCommand');

export type BrowserActCommand = z.infer<typeof BrowserActCommandSchema>;

/**
 * What the page reports about itself alongside every driving result: enough for
 * an agent to know where it is without reading the whole document back.
 */
export const BrowserPageSummarySchema = z
  .object({
    title: z.string().max(512),
    url: z.string().max(2_048),
    focused: z.string().max(256).nullable(),
  })
  .openapi('BrowserPageSummary');

export type BrowserPageSummary = z.infer<typeof BrowserPageSummarySchema>;

/** Cap on one `browser_read_page` outline as it crosses the wire. */
export const DEVTOOLS_OUTLINE_MAX_CHARS = 65_536;

/**
 * The outcome of one driving round trip, relayed by the client from the in-page
 * shim to `POST /api/sessions/:id/devtools/action`.
 *
 * Exactly one result ever arrives per `requestId`, and `ok` decides which half
 * is filled: `did`/`page` on success, one plain `error` sentence on failure.
 */
export const DevtoolsActionResultSchema = z
  .object({
    hostOutcome: z.enum(['host', 'page-reported']).optional(),
    bridgeGeneration: z.string().min(1).max(128).optional(),
    requestId: z.string().max(128),
    ok: z.boolean(),
    did: z.string().max(2_048).optional(),
    matched: z.number().int().min(0).optional(),
    documentId: z.string().max(256).optional(),
    page: BrowserPageSummarySchema.optional(),
    outline: z.string().max(DEVTOOLS_OUTLINE_MAX_CHARS).optional(),
    truncated: z.boolean().optional(),
    waitedMs: z.number().int().min(0).optional(),
    /**
     * Whether the window kept a recording frame from this action.
     *
     * The frame itself never travels: the client holds it until the recording
     * is stopped and encoded there (spec `canvas-agent-seat` §3.2). This flag is
     * all the server needs, and it is the only honest way to count — the server
     * asked for a frame, and only the window can say whether one came back.
     */
    captured: z.boolean().optional(),
    error: z.string().max(2_048).optional(),
  })
  .openapi('DevtoolsActionResult');

export type DevtoolsActionResult = z.infer<typeof DevtoolsActionResultSchema>;

/**
 * The multipart form fields that accompany one finished recording on
 * `POST /api/sessions/:id/devtools/recording` (spec `canvas-agent-seat` §3.4).
 *
 * The two FILE parts — `recording` (the GIF) and `keyframe` (the last frame as
 * a PNG) — are read by multer and never appear here. Nothing in this body names
 * a destination: `requestId` identifies the round trip the server is already
 * awaiting, and the server takes the filename from its own recording state, so
 * a caller can never choose where the bytes land.
 */
export const DevtoolsRecordingUploadSchema = z
  .object({
    hostOutcome: z.enum(['host', 'page-reported']).optional(),
    bridgeGeneration: z.string().min(1).max(128).optional(),
    documentId: z.string().max(256).optional(),
    requestId: z.string().min(1).max(128),
    /** How many frames the window actually encoded, which is what the tool reports. */
    frames: z.coerce.number().int().min(1).max(62).optional(),
    /** Wall-clock length of the recording in milliseconds, as the window measured it. */
    durationMs: z.coerce
      .number()
      .int()
      .min(0)
      .max(24 * 60 * 60 * 1_000)
      .optional(),
    /**
     * Why there is no file, in one sentence the agent can act on.
     *
     * Sent INSTEAD of the two file parts when the window cannot produce a
     * recording — it came out over the size cap, the page went away mid-run, or
     * the encoder failed. Without it the tool call would sit out its whole
     * thirty-second wait to say something less true than this.
     */
    error: z.string().min(1).max(500).optional(),
  })
  .openapi('DevtoolsRecordingUpload');

export type DevtoolsRecordingUpload = z.infer<typeof DevtoolsRecordingUploadSchema>;

// === Keep awake (spec `keep-awake`, DOR-2718) ===

/** Why this computer cannot be held awake. Mirrors `@dorkos/keep-awake`. */
export const KeepAwakeUnsupportedReasonSchema = z
  .enum(['container', 'tool-missing', 'denied', 'platform'])
  .openapi('KeepAwakeUnsupportedReason');

/** Why this computer cannot be held awake. */
export type KeepAwakeUnsupportedReason = z.infer<typeof KeepAwakeUnsupportedReasonSchema>;

/**
 * Whether DorkOS is keeping this computer awake right now, and for what.
 *
 * Read by `GET /api/keep-awake` and pushed as `keep_awake_status` on the global
 * event stream whenever it changes. Counts and flags only: nothing here names a
 * session or says what an agent is doing.
 */
export const KeepAwakeStatusSchema = z
  .object({
    enabled: z.boolean().openapi({
      description: 'The `keepAwake.whileAgentsWork` setting.',
    }),
    supported: z.boolean().openapi({
      description:
        'Whether this computer can be held awake right now. False with reason `denied` is temporary: it is retried.',
    }),
    reason: KeepAwakeUnsupportedReasonSchema.nullable().openapi({
      description:
        'Why not, when `supported` is false; null otherwise. `denied` is retried on a backoff and when the setting is switched off and on; the others last until restart.',
    }),
    asserted: z.boolean().openapi({
      description: 'Whether the operating system is being told to stay awake right now.',
    }),
    working: z
      .object({
        chats: z.number().int().min(0).openapi({
          description: 'Agent turns in flight that are not room replies or task runs.',
        }),
        rooms: z.number().int().min(0).openapi({ description: 'Room replies in flight.' }),
        tasks: z.number().int().min(0).openapi({
          description: 'Task runs in flight. A run counts once, including its turn.',
        }),
        waking: z.boolean().openapi({
          description: 'Awake for a scheduled run that is about to start.',
        }),
      })
      .openapi({
        description: 'What is keeping the computer awake. Each piece of work counts once.',
      }),
    wake: z
      .object({
        enabled: z.boolean(),
        setup: z.enum(['ready', 'needed', 'unsupported']),
        nextWakeAt: z.string().nullable(),
        setupCommand: z.string().nullable(),
      })
      .openapi({
        description:
          'Waking the computer for scheduled runs. Not built yet: always disabled, `unsupported`, with no next wake and no setup command.',
      }),
  })
  .openapi('KeepAwakeStatus');

/** Whether DorkOS is keeping this computer awake right now, and for what. */
export type KeepAwakeStatus = z.infer<typeof KeepAwakeStatusSchema>;

// === Session stream health (a window that missed a turn) ===

/**
 * What an app window reports when the server says a turn ran on a chat it has
 * open, and its live stream delivered none of it.
 *
 * - `silent-turn`: the server says a turn is running, and the window's stream
 *   has shown no sign of it for a while.
 * - `unrendered-turn`: a turn started and finished on the server, and the
 *   window's stream never delivered any of it.
 *
 * The window reconnects its stream either way. The report is what puts the
 * miss in the server log, where a person can find it.
 */
export const StreamHealthReportSchema = z
  .object({
    kind: z.enum(['silent-turn', 'unrendered-turn']),
    /** How long the window waited without hearing the turn, in milliseconds. */
    silentMs: z.number().int().nonnegative(),
    /** The highest event sequence the window had applied. */
    lastSeq: z.number().int().nonnegative(),
    /** The window's stream connection state when it noticed. */
    connectionState: z.enum(['connecting', 'connected', 'reconnecting', 'disconnected']),
  })
  .openapi('StreamHealthReport');

/** Inferred type for {@link StreamHealthReportSchema}. */
export type StreamHealthReport = z.infer<typeof StreamHealthReportSchema>;
