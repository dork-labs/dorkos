/**
 * Zod schemas for Relay envelopes, budgets, payloads, signals,
 * HTTP API request/query schemas, and dispatch-related schemas.
 *
 * @module shared/relay-envelope-schemas
 */
import { z } from 'zod';
import { extendZodWithOpenApiOnce } from './zod-openapi.js';
import { EffortLevelSchema, PermissionModeSchema, TaskRunTriggerSchema } from './schemas.js';

extendZodWithOpenApiOnce();

/** Canonical route locator for receipt-observed Relay messages. */
export const RelayMessageIdSchema = z
  .string()
  .regex(/^[0-7][0-9A-HJKMNP-TV-Z]{25}$/)
  .openapi('RelayMessageId');

/** Closed reasons for target-delivery refusal or lost observation. */
export const RelayDeliveryFailureCodeSchema = z
  .enum([
    'at_capacity',
    'chat_unavailable',
    'rate_limited',
    'budget_exceeded',
    'initiate_denied',
    'untrusted_bridge_principal',
    'turn_ceiling',
    'adapter_unavailable',
    'not_dispatched',
    'adapter_failed',
    'observation_lost',
  ])
  .openapi('RelayDeliveryFailureCode');

/** Machine-readable delivery observation reason, never inferred from error prose. */
export type RelayDeliveryFailureCode = z.infer<typeof RelayDeliveryFailureCodeSchema>;

/** Fixed public text prevents adapter errors or payload secrets reaching receipt storage. */
export const RELAY_DELIVERY_FAILURE_MESSAGES = {
  at_capacity: 'The agent was busy and did not take this message.',
  chat_unavailable: 'The destination chat was unavailable.',
  rate_limited: 'The sender reached its message limit.',
  budget_exceeded: 'The message reached its delivery budget.',
  initiate_denied: 'This message was not allowed to start the delivery.',
  untrusted_bridge_principal: 'The sender was not allowed to start this delivery.',
  turn_ceiling: 'The agent reached its hourly turn limit.',
  adapter_unavailable: 'No connection was available for this agent delivery.',
  not_dispatched: 'This agent delivery was skipped.',
  adapter_failed: 'The agent delivery reported a failure.',
  observation_lost: 'DorkOS could not confirm how this delivery ended.',
} as const satisfies Record<RelayDeliveryFailureCode, string>;

/** Safe failure details contain fixed text only. */
export const RelayDeliveryFailureSchema = z
  .object({ code: RelayDeliveryFailureCodeSchema, message: z.string().max(200) })
  .strict()
  .superRefine((failure, context) => {
    if (failure.message !== RELAY_DELIVERY_FAILURE_MESSAGES[failure.code]) {
      context.addIssue({
        code: 'custom',
        path: ['message'],
        message: 'Expected fixed failure text',
      });
    }
  })
  .openapi('RelayDeliveryFailure');

/** Minimized authoritative observation of one HTTP agent-target delivery. */
export const RelayDeliveryReceiptSchema = z
  .object({
    messageId: RelayMessageIdSchema,
    scope: z.literal('agent_delivery'),
    state: z.enum(['accepted', 'delivered', 'failed', 'outcome_unknown']),
    acceptedAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
    settledAt: z.string().datetime().optional(),
    expiresAt: z.string().datetime(),
    failure: RelayDeliveryFailureSchema.optional(),
  })
  .strict()
  .superRefine((receipt, context) => {
    const settled = receipt.settledAt !== undefined;
    const failure = receipt.failure;
    const valid =
      (receipt.state === 'accepted' && !settled && !failure) ||
      (receipt.state === 'delivered' && settled && !failure) ||
      (receipt.state === 'failed' && settled && failure && failure.code !== 'observation_lost') ||
      (receipt.state === 'outcome_unknown' && settled && failure?.code === 'observation_lost');
    if (!valid) {
      context.addIssue({ code: 'custom', message: 'Receipt state and settlement must agree' });
    }
  })
  .openapi('RelayDeliveryReceipt');

/** Public receipt excludes subject, ownership, observer token and message content. */
export type RelayDeliveryReceipt = z.infer<typeof RelayDeliveryReceiptSchema>;

// === Subject grammar (documentation) ===

/**
 * How an agent's Relay inbox address is spelled, as a template for prose.
 *
 * The address itself is BUILT by `agentSubject()` in
 * `packages/relay/src/lib/subjects.ts`, which is the single authoritative
 * grammar; this is only the shape, and it lives in `@dorkos/shared` because
 * `@dorkos/relay` is a server-side package the client cannot import while the
 * app still shows this format to a person (the agent-settings context
 * preview). `packages/relay/src/__tests__/subject-matcher.test.ts` asserts the
 * built subject against this template, so the two cannot drift.
 *
 * Load-bearing, not decorative: every namespace access rule is written against
 * this four-segment shape, and a two-segment `relay.agent.{agentId}` taught by
 * prose is what sent agents into ACCESS_DENIED for a full release (DOR-1337).
 */
export const AGENT_SUBJECT_FORMAT = 'relay.agent.{namespace}.{agentId}' as const;

// === Enums ===

export const PerformativeSchema = z
  .enum(['request', 'inform', 'query', 'propose', 'accept', 'reject', 'cfp', 'failure'])
  .openapi('Performative');

export type Performative = z.infer<typeof PerformativeSchema>;

export const SignalTypeSchema = z
  .enum(['typing', 'presence', 'read_receipt', 'delivery_receipt', 'progress', 'backpressure'])
  .openapi('SignalType');

export type SignalType = z.infer<typeof SignalTypeSchema>;

export const ChannelTypeSchema = z
  .enum(['dm', 'group', 'channel', 'thread'])
  .openapi('ChannelType');

export type ChannelType = z.infer<typeof ChannelTypeSchema>;

// === Budget ===

export const RelayBudgetSchema = z
  .object({
    hopCount: z.number().int().min(0),
    maxHops: z.number().int().min(1).default(5),
    ancestorChain: z.array(z.string()),
    ttl: z
      .number()
      .int()
      .min(0)
      .openapi({ description: 'Absolute expiry timestamp (ms since epoch)' }),
    callBudgetRemaining: z.number().int().min(0),
  })
  .openapi('RelayBudget');

export type RelayBudget = z.infer<typeof RelayBudgetSchema>;

// === Envelope ===

export const RelayEnvelopeSchema = z
  .object({
    id: z.string().describe('ULID message ID'),
    subject: z.string(),
    from: z.string(),
    replyTo: z.string().optional(),
    budget: RelayBudgetSchema,
    createdAt: z.string().datetime(),
    payload: z.unknown(),
    // The one hop AsyncLocalStorage provably cannot cross: a republish mints a
    // fresh ULID, so the inbound and outbound `id`s of one logical delivery are
    // unrelated values. The correlation id therefore has to ride the envelope.
    //
    // OPTIONAL, and it must stay optional: every existing producer and every
    // envelope already sitting in a maildir predates this field and must keep
    // parsing.
    dispatchId: z
      .string()
      .optional()
      .describe('Opaque correlation id joining every hop of one dispatch'),
  })
  .openapi('RelayEnvelope');

export type RelayEnvelope = z.infer<typeof RelayEnvelopeSchema>;

// === Relay Flow (topology pulse) ===

/** Direction a relay message travels across a binding edge. */
export const RelayFlowDirectionSchema = z
  .enum(['inbound', 'outbound'])
  .openapi('RelayFlowDirection');

export type RelayFlowDirection = z.infer<typeof RelayFlowDirectionSchema>;

/**
 * Metadata-only signal that one relay message was delivered across a binding
 * edge, used solely to animate a transient pulse on the topology. Carries the
 * routing skeleton and NOTHING about the message itself — no payload, text,
 * subject, or chat id.
 */
export const RelayFlowEventSchema = z
  .object({
    /** Binding UUID. The client maps this to edge id `binding:{bindingId}`. */
    bindingId: z.string(),
    /** Adapter instance id (`binding.adapterId`); edge source `adapter:{adapterId}`. */
    adapterId: z.string(),
    /** Mesh agent id (`binding.agentId`); edge target. */
    agentId: z.string(),
    /** Travel direction: `inbound` = adapter→agent (source→target). */
    direction: RelayFlowDirectionSchema,
    /** Emit timestamp (ISO 8601), for client-side staleness/coalescing. */
    at: z.string().datetime(),
  })
  .openapi('RelayFlowEvent');

export type RelayFlowEvent = z.infer<typeof RelayFlowEventSchema>;

// === Standard Payload ===

export const AttachmentSchema = z
  .object({
    path: z.string(),
    filename: z.string(),
    mimeType: z.string(),
    size: z.number().int().optional(),
  })
  .openapi('Attachment');

export type Attachment = z.infer<typeof AttachmentSchema>;

export const ResponseContextSchema = z
  .object({
    platform: z.string(),
    maxLength: z.number().int().optional(),
    supportedFormats: z.array(z.string()).optional(),
    instructions: z.string().optional(),
    formattingInstructions: z.string().optional(),
  })
  .openapi('ResponseContext');

export type ResponseContext = z.infer<typeof ResponseContextSchema>;

export const StandardPayloadSchema = z
  .object({
    content: z.string(),
    senderName: z.string().optional(),
    senderAvatar: z.string().optional(),
    channelName: z.string().optional(),
    channelType: ChannelTypeSchema.optional(),
    attachments: z.array(AttachmentSchema).optional(),
    responseContext: ResponseContextSchema.optional(),
    performative: PerformativeSchema.optional(),
    conversationId: z.string().optional(),
    correlationId: z.string().optional(),
    platformData: z.unknown().optional(),
  })
  .openapi('StandardPayload');

export type StandardPayload = z.infer<typeof StandardPayloadSchema>;

// === Signals ===

export const SignalSchema = z
  .object({
    type: SignalTypeSchema,
    state: z.string(),
    endpointSubject: z.string(),
    timestamp: z.string().datetime(),
    data: z.unknown().optional(),
  })
  .openapi('Signal');

export type Signal = z.infer<typeof SignalSchema>;

// === HTTP API Request/Query Schemas ===

export const RelaySendMessageRequestSchema = z
  .object({
    subject: z.string().min(1),
    payload: z.unknown(),
    from: z.string().min(1),
    replyTo: z.string().optional(),
    budget: z
      .object({
        maxHops: z.number().int().min(1).optional(),
        ttl: z.number().int().optional(),
        callBudgetRemaining: z.number().int().min(0).optional(),
      })
      .optional(),
  })
  .openapi('RelaySendMessageRequest');

export type RelaySendMessageRequest = z.infer<typeof RelaySendMessageRequestSchema>;

/** @deprecated since 0.135, remove in 0.155. Use `RelaySendMessageRequestSchema` — renamed to avoid collision with schemas.ts */
export const SendMessageRequestSchema = RelaySendMessageRequestSchema;
/** @deprecated since 0.135, remove in 0.155. Use `RelaySendMessageRequest` — renamed to avoid collision with schemas.ts */
export type SendMessageRequest = RelaySendMessageRequest;

export const MessageListQuerySchema = z
  .object({
    subject: z.string().optional(),
    status: z.enum(['new', 'cur', 'failed']).optional(),
    from: z.string().optional(),
    cursor: z.string().optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  })
  .openapi('MessageListQuery');

export type MessageListQuery = z.infer<typeof MessageListQuerySchema>;

/**
 * Inbox status filter values, keyed to the real message status enum
 * (`pending` | `delivered` | `failed`) plus `all` to opt out of filtering
 * entirely.
 */
export const InboxStatusFilterSchema = z
  .enum(['pending', 'delivered', 'failed', 'all'])
  .openapi('InboxStatusFilter');

export const InboxQuerySchema = z
  .object({
    status: InboxStatusFilterSchema.default('pending').openapi({
      description:
        'Filter messages by status. Defaults to "pending" (deliverable, unread messages) so ' +
        'budget-rejected failures never surface silently next to real deliverables. Pass ' +
        '"failed" to see budget-rejected/dead-lettered messages, "delivered" for already-read ' +
        'ones (metadata only — the payload is removed once a message completes), or "all" for ' +
        'every status.',
    }),
    cursor: z.string().optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  })
  .openapi('InboxQuery');

export type InboxQuery = z.infer<typeof InboxQuerySchema>;

/**
 * Every shape a real endpoint hash takes, and nothing else.
 *
 * The registry stores an endpoint's subject verbatim as its hash (dot-separated
 * tokens, which may include the `*` and `>` wildcards), the publisher uses the
 * synthetic `*`, and adapter delivery uses `adapter:<subject>`. All of them are
 * a single directory name under the mailbox root, so this pattern admits no
 * separator, no `.` or `..` segment, and no empty string — a filter value that
 * would climb out of the mailbox root is a 400, not a read.
 */
export const ENDPOINT_HASH_REGEX = /^(adapter:)?[A-Za-z0-9_*>-]+(\.[A-Za-z0-9_*>-]+)*$/;

/** Query parameters for listing dead letters, optionally scoped to one endpoint. */
export const DeadLetterQuerySchema = z
  .object({
    endpointHash: z
      .string()
      .regex(ENDPOINT_HASH_REGEX)
      .optional()
      .openapi({ description: 'Only list dead letters filed for this endpoint hash.' }),
  })
  .openapi('DeadLetterQuery');

export type DeadLetterQuery = z.infer<typeof DeadLetterQuerySchema>;

export const EndpointRegistrationSchema = z
  .object({
    subject: z.string().min(1),
    description: z.string().optional(),
  })
  .openapi('EndpointRegistration');

export type EndpointRegistration = z.infer<typeof EndpointRegistrationSchema>;

// === Task Dispatch ===

/**
 * Subject prefix one task's dispatch envelope is published to.
 *
 * The concrete subject is this prefix plus the task id and NOTHING else — see
 * {@link isTaskDispatchSubject}, which is the rule a receiver must apply rather
 * than a bare `startsWith`.
 */
export const TASK_DISPATCH_SUBJECT_PREFIX = 'relay.system.tasks.';

/**
 * The subject one task's dispatch is published to.
 *
 * @param taskId - The task being dispatched.
 */
export function taskDispatchSubject(taskId: string): string {
  return `${TASK_DISPATCH_SUBJECT_PREFIX}${taskId}`;
}

/**
 * Whether a subject is EXACTLY one task's dispatch subject.
 *
 * A receiver claims {@link TASK_DISPATCH_SUBJECT_PREFIX} as a prefix, so every
 * subject BENEATH a dispatch subject reaches it too — and a prefix test alone
 * then reads `relay.system.tasks.<id>.<anything>` as a dispatch. That is not
 * hypothetical: the task path used to stream a run's own progress to
 * `relay.system.tasks.<id>.response`, every event of which came straight back
 * in as a malformed dispatch and dead-lettered. One live run produced 279
 * "could not be delivered" notifications (DOR-1567).
 *
 * Task ids are ULIDs, which contain no dot, so "the tail is one segment" is the
 * whole test.
 *
 * @param subject - The subject a message arrived on.
 */
export function isTaskDispatchSubject(subject: string): boolean {
  if (!subject.startsWith(TASK_DISPATCH_SUBJECT_PREFIX)) return false;
  const tail = subject.slice(TASK_DISPATCH_SUBJECT_PREFIX.length);
  return tail.length > 0 && !tail.includes('.');
}

export const TaskDispatchPayloadSchema = z
  .object({
    type: z.literal('task_dispatch'),
    taskId: z.string(),
    runId: z.string(),
    prompt: z.string(),
    cwd: z.string().nullable(),
    // The scheduled run's safety posture, handed straight to the agent session
    // it starts — so the wire contract holds it to the same enum every other
    // surface uses, rather than any string.
    permissionMode: PermissionModeSchema,
    taskName: z.string(),
    cron: z.string().nullable(),
    /**
     * How this run started, in the same closed vocabulary the run row uses.
     *
     * **Closed rather than `z.string()`, and the receiver is the reason.** It
     * reads this field to decide whether the run is unattended — whether an ask
     * it raises is refused on the spot or waits for the person who clicked Run
     * now (`adapters/claude-code/task-handler.ts`, spec
     * `unattended-session-permission-prompts`). An open string lets a typo, or a
     * fixture inventing a word like `cron`, read as "not scheduled" and quietly
     * restore the ten-minute wait to a run nobody is watching. Now such an
     * envelope fails to parse instead, which is where a wire mistake belongs.
     */
    trigger: TaskRunTriggerSchema,
    /**
     * The unattended-run briefing the agent starts with — what job this is,
     * what schedule raised it, and that nobody is here to answer questions
     * (`buildTaskAppend` server-side).
     *
     * On the wire because the receiver runs in another process and cannot
     * rebuild it: the task's agent id and the run's trigger are not otherwise
     * here. Optional so an envelope written before this field existed — a
     * dead-letter replay, say — still parses; a run without it simply gets no
     * briefing, which is what every relay-dispatched run got before DOR-1567.
     */
    systemPromptAppend: z.string().optional(),
    /**
     * The allow rules a person approved for this task's runs (DOR-3637), applied
     * to this turn's launch only and never written to a settings file.
     *
     * On the wire beside `permissionMode`, which already travels here at the
     * same trust: the receiver cannot read the task row. Optional so an older
     * envelope still parses; a run without it gets no task rules. Up to 20 allow
     * rules and 20 approved connector reads (DOR-4832).
     */
    approvedAllow: z.array(z.string().min(1).max(300)).max(40).optional(),
    /**
     * The session this run must execute on (DOR-1571).
     *
     * Absent means "use `runId`" — the isolated-per-run default every
     * non-sticky run has always had. A STICKY task resolves this to its stable
     * `sticky-<taskId>` session on the scheduler side (which has the store to
     * decide it) and carries it here, so the receiver runs the turn on the
     * shared session rather than a fresh one and writes that same id onto the
     * run row. Optional so an envelope written before this field existed still
     * parses.
     */
    sessionId: z.string().optional(),
    /**
     * Whether {@link TaskDispatchPayloadSchema.sessionId} already has history to
     * RESUME rather than start fresh (DOR-1571).
     *
     * `hasStarted` at the agent seam. Only meaningful for a sticky run whose
     * session has run before; the scheduler decides it from the run history and
     * carries it here, because the receiver cannot see that history. Absent or
     * false means start fresh, which is every non-sticky run and a sticky task's
     * first run.
     */
    resumeSession: z.boolean().optional(),
    /**
     * Which agent runtime must execute this run (DOR-1614).
     *
     * On the wire because a dispatch subject is `relay.system.tasks.<taskId>`
     * and has nowhere to carry it, and because the receiver runs in another
     * process: nothing there can re-derive which runtime the scheduler resolved
     * for this task. A receiver that does not hold the named runtime refuses
     * the dispatch rather than running it on another one.
     *
     * A free-form string, not the runtime enum, for the same reason the task's
     * own `runtime` field is: which runtimes exist is a registration question
     * answered at run time, not a parse question. Absent means "the receiver's
     * default runtime" — every envelope written before this field existed, and
     * every task the scheduler has resolved no per-task runtime for.
     */
    runtime: z.string().min(1).optional(),
    /**
     * The model this run resolved to, in the executing runtime's own id space
     * (DOR-1347).
     *
     * Resolved on the SCHEDULER side and carried, for the same reason
     * `systemPromptAppend` is: the ladder behind it reads the task row, the
     * agent's manifest and the server's config, none of which the receiver can
     * see. Optional, and absent means "the runtime decides" — which is what
     * every task envelope meant before this field, so an envelope written by an
     * older build (a dead-letter replay) still parses and still runs.
     */
    model: z.string().min(1).optional(),
    /**
     * The reasoning-effort rung this run resolved to, on the shared ladder.
     * Absent means unset. Dropped by the scheduler for a runtime whose API has
     * no effort, so a receiver never has to know which those are.
     */
    effort: EffortLevelSchema.optional(),
    /**
     * Which Claude account this run should start on, as a registry id
     * (DOR-2384) — the schedule's own `account`, carried so a run dispatched
     * over relay launches on the same subscription a direct run would.
     *
     * The receiver hands it to the runtime as the launch `accountHint`, the top
     * rung of the account ladder. No guard applies: a schedule's account is the
     * operator's approved choice. Only a run that starts a conversation reads
     * it, and an id no longer registered falls through the ladder. Absent means
     * the agent's account, then the default — every envelope written before
     * this field existed.
     */
    account: z.string().min(1).optional(),
    /**
     * The task's time limit as a person reads it ("30m"), so a run the
     * receiver stops at its deadline can say how long it had (DOR-3033). The
     * envelope's TTL is an absolute instant and names no span. Absent leaves
     * the sentence without a number, as every envelope before this field did.
     */
    timeLimit: z.string().min(1).max(40).optional(),
    /**
     * The run's time limit in milliseconds, counted from when its turn starts
     * rather than from the dispatch: a turn can wait in line for a free agent
     * slot first, and that wait must not spend the limit (DOR-4576). The
     * envelope's TTL stays the outer bound, so this can never lengthen a run
     * past it. Absent counts the TTL alone, as every envelope before this
     * field did, and so does a value that is not a positive whole number: a bad
     * value falls back to today's behaviour, never to no limit.
     */
    timeLimitMs: z.number().int().positive().optional().catch(undefined),
    /**
     * The home of the task's agent, when it has one (spec `agent-home-desk`
     * §3.2 row 12). The receiver hands it to the runtime as
     * `MessageOpts.forAgent`, so identity is read from that home and a `cwd`
     * that resolves to another agent's home is refused. Carried beside `cwd`,
     * which alone would already decide identity, so it can only narrow what a
     * forged envelope could claim. Absent for an agent-less task.
     */
    forAgent: z.string().min(1).optional(),
  })
  .openapi('TaskDispatchPayload');

export type TaskDispatchPayload = z.infer<typeof TaskDispatchPayloadSchema>;

// === Task Cancel ===

/**
 * Subject prefix a stop request for one run is published to (DOR-808).
 *
 * Two namespaces were ruled out, and both for reasons that bite.
 *
 * NOT under `relay.system.tasks.`, which the Claude Code adapter claims as a
 * delivery prefix: a stop must reach a run that is already holding one of the
 * adapter's concurrency slots, and anything routed through `deliver()` queues
 * behind exactly the run it is trying to end. It travels the way tool approvals
 * do instead — a subscription the adapter registers on start.
 *
 * NOT under `relay.system.` at all, which is subtler and worse. A subscriber is
 * counted as a DELIVERY unless it explicitly refuses, and a passive watcher on
 * `relay.system.>` (the removed `GET /api/relay/stream` was one) only forwards
 * what it sees. A watcher attached to a stop's subject therefore
 * makes every stop report "delivered" while nothing was stopped — the honest
 * "nobody took it" answer becomes unreachable precisely when it is true.
 * `relay.control.` is outside every such watch pattern, and the bus
 * refuses a mailbox there outright — not because a mailbox would swallow the
 * stop (it would not: the Maildir watcher re-dispatches to the same
 * subscribers, so the handler still runs), but because `deliveredTo` would
 * then count the mailbox and report the same false confirmation by a second
 * route.
 *
 * The concrete subject is this prefix plus the run id, so a trace row names the
 * run it belongs to.
 */
export const TASK_CANCEL_SUBJECT_PREFIX = 'relay.control.task-cancel.';

/**
 * The only principal allowed to stop a run.
 *
 * Server-injected on publish and not reachable from a model, so a handler that
 * checks it knows the request came from the scheduler acting on a person's
 * button press — not from an agent that guessed a run id.
 */
export const TASK_SCHEDULER_PRINCIPAL = 'relay.system.tasks.scheduler';

// === Server-owned destinations ===

/** Namespace reserved for document-origin messages, with opaque document IDs. */
export const DOC_SUBJECT_PREFIX = 'relay.doc.';

/**
 * Whether an address is in the reserved document namespace, including its root.
 * @param subject - A sender or concrete address; lookalike namespaces are distinct.
 */
export function isDocumentSubject(subject: string): boolean {
  const lower = subject.toLowerCase();
  return lower === 'relay.doc' || lower.startsWith(DOC_SUBJECT_PREFIX);
}

/**
 * Destination namespaces only the server may send to.
 *
 * `relay.system.*` carries the server's own traffic: a scheduled run's
 * dispatch (`relay.system.tasks.*`), a tool approval's answer
 * (`relay.system.approval.*`), and the notices DorkOS posts. `relay.control.*`
 * carries its stop signals; `relay.doc.*` reserves document-origin routing. A handler on one of these subjects acts on what the
 * message says, so an agent that can send here can forge a task run or answer
 * its own approval (DOR-2416, DOR-2431). Those handlers also check the sender;
 * this is the door in front of them.
 *
 * The bus holds the matching sender rule (`SERVER_DESTINATION_SENDERS` in
 * `@dorkos/relay`); refusing a mailbox here (`SERVER_MANAGED_PREFIXES`) is a
 * third, separate rule. Public HTTP and MCP sends use this same reachability guard.
 */
export const SERVER_DESTINATION_PREFIXES = [
  'relay.system.',
  'relay.control.',
  DOC_SUBJECT_PREFIX,
] as const;

/** One server-owned subject agents may still send to, with the reason it is safe. */
export interface AgentSendableServerSubject {
  /** The exact subject. Never a prefix or a pattern. */
  readonly subject: string;
  /** Why an agent needs it, and why no handler there trusts what it says. */
  readonly reason: string;
}

/**
 * The server-owned subjects an agent may send to anyway. Empty on purpose.
 *
 * Audited 2026-09 (DOR-2432): no agent workflow sends to either namespace.
 * The scheduler, the stop paths, the approval bridges and the notifiers all
 * publish as server principals, and the only mailbox there,
 * `relay.system.console`, has no reader that acts on it. An entry added here
 * must name the exact subject and say why its handler is safe to reach, and the
 * test that pins this list must change with it.
 */
export const AGENT_SENDABLE_SERVER_SUBJECTS: readonly AgentSendableServerSubject[] = [];

/**
 * The refusal every agent-facing send path returns for a server-owned address.
 * Names the rule, so the model reading it knows not to retry another spelling.
 */
export const SERVER_DESTINATION_REFUSAL =
  'relay.system.* and relay.control.* addresses belong to DorkOS; agents cannot send to them. ' +
  'Document addresses under relay.doc.* are reserved for DorkOS too.';

/**
 * Whether a message sent to `subject` could land in a server-owned namespace,
 * and is not on {@link AGENT_SENDABLE_SERVER_SUBJECTS}.
 *
 * A subject may carry wildcards (`relay.*.console`, `relay.>`), and a publish
 * delivers to every mailbox its pattern matches, so this asks whether the
 * pattern COULD match a server subject, not only whether it is written as one.
 * Tokens compare without regard to case: the bus matches case-sensitively
 * today, and refusing `relay.SYSTEM.*` as well costs nothing legitimate.
 *
 * @param subject - The destination (or reply address) a caller asked for.
 */
export function reachesServerDestination(subject: string): boolean {
  if (isDocumentSubject(subject)) return true;
  if (AGENT_SENDABLE_SERVER_SUBJECTS.some((entry) => entry.subject === subject)) return false;
  const tokens = subject.split('.');
  return SERVER_DESTINATION_PREFIXES.some((prefix) => {
    const prefixTokens = prefix.slice(0, -1).split('.');
    for (let i = 0; i < prefixTokens.length; i++) {
      const token = tokens[i];
      if (token === undefined) return false;
      if (token === '>') return true;
      if (token === '*') continue;
      if (token.toLowerCase() !== prefixTokens[i]) return false;
    }
    // Doc also reserves its bare root, including two-token wildcard patterns.
    // System/control retain their existing descendant-only root semantics.
    return prefix === DOC_SUBJECT_PREFIX || tokens.length > prefixTokens.length;
  });
}

/** Every relay subject the scheduler publishes under. */
export const TASK_SUBJECT_PREFIX = 'relay.system.tasks.';

/**
 * What a person is shown in place of a `relay.system.tasks.*` subject.
 *
 * Lives here because TWO resolvers render it and they must never disagree: the
 * server's `subject-resolver.ts` (activity rows, trace views) and the client's
 * `resolve-label.ts` (the relay feed, which resolves locally to avoid a server
 * round-trip). They sat in separate files saying "Tasks Scheduler" apiece, and
 * the DOR-1490 rename found exactly the drift that arrangement invites: one
 * was renamed, the other was not, and the same object had two names on two
 * screens. A shared constant is the guard — there is no second copy left to
 * fall out of step.
 */
export const TASK_SUBJECT_LABEL = 'Scheduled tasks';

export const TaskCancelPayloadSchema = z
  .object({
    type: z.literal('task_cancel'),
    /** The run to stop. Authoritative — the subject's tail is for humans. */
    runId: z.string(),
  })
  .openapi('TaskCancelPayload');

export type TaskCancelPayload = z.infer<typeof TaskCancelPayloadSchema>;

// === Agent Turn Cancel ===

/**
 * Subject prefix a stop request for one agent turn is published to (DOR-791).
 *
 * The same reasoning as {@link TASK_CANCEL_SUBJECT_PREFIX}, for the other kind
 * of work a runtime adapter executes on somebody else's behalf. A turn started
 * by an A2A `message/send` runs inside the adapter, so the gateway holds no
 * handle on it: dropping its reply subscription abandons the stream and leaves
 * the model running — and billing — for as long as it wants. The stop travels
 * the bus the message did.
 *
 * `relay.control.` for the same two reasons: a stop must not queue behind the
 * turn it exists to end (so it arrives by subscription, not delivery), and
 * nothing may attach a watcher to it, because a watcher counts as a delivery
 * and would make every unanswered stop report success.
 *
 * The concrete subject is this prefix plus the A2A task id, so a trace row
 * names the task it belongs to; the payload's `replyTo` is what actually
 * identifies the turn.
 */
export const AGENT_CANCEL_SUBJECT_PREFIX = 'relay.control.agent-cancel.';

/**
 * The only principal allowed to stop an agent turn.
 *
 * Server-injected on publish and not reachable from a model, exactly like
 * {@link TASK_SCHEDULER_PRINCIPAL}: a handler that checks it knows the request
 * came from the A2A gateway acting on its caller's `tasks/cancel`, and not from
 * a publisher that guessed a reply subject.
 */
export const A2A_GATEWAY_PRINCIPAL = 'relay.system.a2a.gateway';

/**
 * The sender an A2A caller's message reaches an agent from. It shapes nothing
 * about the turn; the turn reads its words, and names who is talking as
 * {@link A2A_CLIENT_NAME}.
 */
export const A2A_GATEWAY_SENDER = 'a2a-gateway';

/**
 * Who a turn the A2A gateway starts is told is talking. The gateway builds
 * every message it sends, so the name is a constant, never a caller's.
 */
export const A2A_CLIENT_NAME = 'a2a-client';

/** Why a turn is being stopped, in the words its runner writes to the log. */
export const AgentCancelReasonSchema = z.enum(['caller_canceled', 'caller_timeout']);

export type AgentCancelReason = z.infer<typeof AgentCancelReasonSchema>;

export const AgentCancelPayloadSchema = z
  .object({
    type: z.literal('agent_cancel'),
    /**
     * The reply subject of the turn to stop — authoritative, and the reason
     * this is not the agent id: a reply subject is minted per execution, so it
     * names ONE turn even when two turns of the same task run at once.
     */
    replyTo: z.string(),
    /** Whether the caller cancelled or simply stopped waiting. */
    reason: AgentCancelReasonSchema,
  })
  .openapi('AgentCancelPayload');

export type AgentCancelPayload = z.infer<typeof AgentCancelPayloadSchema>;

// === Console Relay Receipt ===

export const RelayReceiptSchema = z
  .object({
    messageId: z.string(),
    traceId: z.string(),
  })
  .openapi('RelayReceipt');

export type RelayReceipt = z.infer<typeof RelayReceiptSchema>;

// === Dispatch Result ===

/**
 * Published by CCA to relay.inbox.dispatch.* as the final event.
 * Also published to relay.inbox.query.* (existing behavior, done field added).
 */
export const RelayAgentResultPayloadSchema = z
  .object({
    type: z.literal('agent_result'),
    text: z.string().describe('Full collected response text from the agent session'),
    done: z.literal(true),
    error: z
      .string()
      .optional()
      .describe(
        'Present only when the agent turn failed. `text` then holds whatever was ' +
          'streamed before the failure, so a reader must check this field before ' +
          'treating the result as an answer (DOR-1337).'
      ),
    continuing: z
      .literal(true)
      .optional()
      .describe(
        'Present when the agent is still working in the background after this turn — ' +
          'a helper, a shell, a timer — so it may report again. On an inbox that stays ' +
          'open, that later report may arrive, for up to 30 minutes, as another ' +
          'agent_result marked `late`; one carrying `ended` says nothing more is coming. ' +
          'A server restart ends the wait without one (DOR-2717).'
      ),
    late: z
      .literal(true)
      .optional()
      .describe(
        'Present on a result the agent produced in a turn it started on its own, after ' +
          'the turn this message started had already ended — typically a helper it ' +
          'launched reporting back. It answers the same request (DOR-2717).'
      ),
    ended: z
      .enum(['expired', 'superseded', 'stopped'])
      .optional()
      .describe(
        'Present only on the closing result of a wait announced by `continuing`: no later ' +
          'report will come. `expired` — the 30-minute window passed; `superseded` — someone ' +
          'gave the agent new work in that conversation; `stopped` — the connection ' +
          'delivering it was stopped. Carries no text, and is not a failure: `error` keeps ' +
          'meaning the turn failed (DOR-2717).'
      ),
  })
  .openapi('RelayAgentResultPayload');

export type RelayAgentResultPayload = z.infer<typeof RelayAgentResultPayloadSchema>;

// === Conversation View ===

export const SubjectLabelSchema = z
  .object({
    label: z.string(),
    raw: z.string(),
  })
  .openapi('SubjectLabel');

export type SubjectLabel = z.infer<typeof SubjectLabelSchema>;

export const RelayConversationSchema = z
  .object({
    id: z.string(),
    direction: z.enum(['outbound', 'inbound']),
    status: z.enum(['delivered', 'failed', 'pending']),
    from: SubjectLabelSchema,
    to: SubjectLabelSchema,
    preview: z.string(),
    payload: z.unknown().optional(),
    responseCount: z.number(),
    sentAt: z.string(),
    completedAt: z.string().optional(),
    durationMs: z.number().optional(),
    subject: z.string(),
    sessionId: z.string().optional(),
    clientId: z.string().optional(),
    traceId: z.string().optional(),
    failureReason: z.string().optional(),
  })
  .openapi('RelayConversation');

export type RelayConversation = z.infer<typeof RelayConversationSchema>;
