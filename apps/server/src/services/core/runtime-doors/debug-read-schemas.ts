/**
 * What the operator's diagnostic reads answer (`debug-read-capabilities.ts`,
 * DOR-4978): ids, counts, coarse enums and ISO timestamps only, never message
 * text, prompts, file paths or agent-written strings.
 *
 * @module services/core/runtime-doors/debug-read-schemas
 */
import { z } from 'zod';
import { SessionLifecycleSchema } from '@dorkos/shared/schemas';
import { TraceSpanStatusSchema } from '@dorkos/shared/relay-schemas';
import type { RefusalReason } from '../../telemetry/refusals.js';

/** Mirrors `DISPATCH_BUFFER_SIZE` (`services/telemetry/dispatch-buffers.ts`). */
export const DISPATCH_RING_SIZE = 256;
/** Mirrors `PHANTOM_BUFFER_SIZE` (`services/telemetry/phantom-cancellations.ts`). */
export const PHANTOM_RING_SIZE = 64;

/** The `?limit=` every ring read takes: read leniently, never refused. */
export const RingLimitInputSchema = z.object({
  limit: z
    .string()
    .optional()
    .describe(
      `How many recent rows to return; default 50. Clamped to 1-${DISPATCH_RING_SIZE}, ` +
        'never refused: a value that is not a number reads as the default.'
    ),
});

const isoTime = z.string().describe('ISO 8601.');
const DispatchOriginSchema = z
  .enum(['room', 'session', 'task', 'relay', 'queue-recovery'])
  .describe('Where the dispatch came from, for grouping.');

const RecentDispatchSchema = z.object({
  dispatchId: z.string(),
  origin: DispatchOriginSchema,
  startedAt: isoTime,
  endedAt: isoTime.nullable().describe('`null` while the dispatch still runs.'),
  outcome: z
    .enum(['answered', 'quiet', 'refused', 'failed', 'halted', 'unfinished'])
    .nullable()
    .describe('How it ended; `null` while it still runs.'),
  roomId: z.string().optional(),
  sessionId: z.string().optional(),
});

const ActiveClaimSchema = z.object({
  roomId: z.string(),
  authorId: z.string(),
  entryId: z.string(),
  cascadeRoot: z.string(),
  dispatchId: z.string(),
  claimedAt: isoTime,
  heldMs: z.number().describe('How long the claim has been held, at the moment of the read.'),
  pastDeadline: z.boolean().describe('The room stopped waiting, but the turn still runs.'),
});

const HeldMessageSchema = z.object({
  roomId: z.string(),
  authorId: z.string(),
  entryId: z.string(),
  behindRoomId: z.string().describe('The room whose turn is in the way.'),
  since: isoTime,
  heldMs: z.number().describe('How long the message has waited, at the moment of the read.'),
});

/** The claims held now, the messages waiting behind them, and the recent dispatches. */
export const DispatchesSchema = z.object({
  claims: z.array(ActiveClaimSchema),
  holds: z.array(HeldMessageSchema),
  recent: z.array(RecentDispatchSchema).describe('Newest first.'),
});

/** Every reason DorkOS gives (`services/telemetry/refusals.ts`); a new one fails to compile here. */
const REFUSAL_REASONS: Record<RefusalReason, true> = {
  agent_busy: true,
  not_addressed_to_me: true,
  turn_failed: true,
  agent_gone: true,
  cascade_depth: true,
  cascade_repeat: true,
  room_budget: true,
  agent_left: true,
  agent_declined: true,
  session_bind_failed: true,
  runtime_gone: true,
  agent_paused: true,
  teammate_fence: true,
  space_wake_budget: true,
  teammate_spend_limit: true,
  teammate_wake_held: true,
  interaction_expired: true,
  no_approval_surface: true,
  no_binding: true,
  chat_blocked: true,
  unreadable_subject: true,
  binding_paused: true,
  receive_denied: true,
  agent_missing: true,
  agent_elsewhere: true,
  session_failed: true,
  rate_limited: true,
  budget_exceeded: true,
  delivery_failed: true,
  empty_content: true,
};
const refusalReasons = Object.keys(REFUSAL_REASONS) as [RefusalReason, ...RefusalReason[]];

const RecentRefusalSchema = z.object({
  at: isoTime,
  dispatchId: z.string().optional(),
  origin: DispatchOriginSchema.optional(),
  reason: z.enum(refusalReasons).describe('Why DorkOS declined, from one closed set.'),
  visibility: z
    .enum(['shown', 'damped', 'silent', 'chosen'])
    .describe('Whether the refusal was shown to anyone.'),
  roomId: z.string().optional(),
  authorId: z.string().optional(),
  sessionId: z.string().optional(),
  entryId: z.string().optional().describe('The room entry it happened over, when there is one.'),
});

/** The recent refusals. */
export const RefusalsSchema = z.object({
  refusals: z.array(RecentRefusalSchema).describe('Newest first.'),
});

const PhantomRecordSchema = z.object({
  at: isoTime,
  sessionId: z.string(),
  path: z.enum(['turn', 'pump']).describe('Which sender saw it.'),
  toolUseIds: z.array(z.string()).describe('Every tool call cancelled in this one message.'),
  mainThread: z.boolean().describe('True when the calls belong to the main thread.'),
  parentToolUseId: z
    .string()
    .nullable()
    .describe('The call that started the subagent; `null` on the main thread.'),
  steered: z.boolean().describe('Whether a corrective note went back into the live turn.'),
});

/** How often Claude Code cancelled its own tool calls, and the recent batches. */
export const PhantomCancellationsSchema = z.object({
  total: z.number().int().nonnegative().describe('Tool calls cancelled.'),
  batches: z.number().int().nonnegative().describe('Messages that carried at least one.'),
  byPath: z.object({
    turn: z.number().int().nonnegative(),
    pump: z.number().int().nonnegative(),
  }),
  mainThread: z.number().int().nonnegative(),
  subagent: z.number().int().nonnegative(),
  steered: z.number().int().nonnegative(),
  sessions: z.number().int().nonnegative().describe('Distinct chats that saw one.'),
  since: isoTime.describe('When this process started counting.'),
  recent: z.array(PhantomRecordSchema).describe('Newest first.'),
});

const ProjectorSchema = z.object({
  sessionId: z.string(),
  retiredIds: z.array(z.string()).describe('Older ids that now point at this chat.'),
  lifecycle: SessionLifecycleSchema,
  seq: z.number().int().describe('The sequence number of the latest event taken in.'),
  subscribers: z.number().int().describe('How many clients hold this chat’s stream.'),
  waiters: z.number().int().describe('Of those, how many wait for the next event now.'),
  eventLogSize: z.number().int().describe('Events kept to fill a gap on reconnect.'),
  ringSize: z.number().int().describe('Events kept for the turn in progress.'),
  persistence: z
    .enum(['history', 'record', 'off'])
    .describe('Whether finished turns are saved, and what for.'),
});

/** The live chat streams in memory. */
export const ProjectorsSchema = z.object({ projectors: z.array(ProjectorSchema) });

const RoomBindingSchema = z.object({
  authorId: z.string(),
  sessionId: z.string(),
  canonical: z
    .enum(['present', 'missing', 'not-applicable', 'unreadable', 'unavailable'])
    .describe(
      'The shared probe’s verdict, the one the doctor reads. `unavailable` means this ' +
        'computer has no Claude Code runtime to ask.'
    ),
  anySlugSweepFound: z
    .boolean()
    .describe('A transcript with this id is on disk under any project folder.'),
  divergence: z
    .enum([
      'stale-slug',
      'runtime-keeps-no-transcript',
      'canonical-unreadable',
      'canonical-unavailable',
      'sweep-blind',
    ])
    .nullable()
    .describe('Why the two answers differ, or `null` when reading them together misleads nobody.'),
});

/** A room's bindings, each with both answers. */
export const RoomBindingsSchema = z.object({ bindings: z.array(RoomBindingSchema) });

/** Every step of one delivery; an error's own text never leaves the server. */
export const RelayTraceSchema = z.object({
  spans: z.array(
    z.object({
      messageId: z.string(),
      subject: z.string(),
      status: TraceSpanStatusSchema,
      kind: z.enum(['delivery', 'lifecycle']),
      sentAt: z.string(),
      deliveredAt: z.string().nullable(),
      hasError: z.boolean(),
    })
  ),
  available: z
    .boolean()
    .describe('False when delivery tracing is off here; `spans` is then empty.'),
});

/** One step of a delivery, as the trace read answers it. */
export type DebugTraceStep = z.infer<typeof RelayTraceSchema>['spans'][number];

/** The document channels' metrics. */
export const DocChannelMetricsSchema = z.object({
  sampledAt: isoTime,
  window: z.literal('retained_current_state'),
  batchesByStatus: z
    .record(z.string(), z.number().int().nonnegative())
    .describe(
      'Kept batches by status: pending, waiting, accepted, dispatching, turn_started, ' +
        'turn_done, failed, expired, cancelled, in_doubt and unknown.'
    ),
  unclaimedWaitingBatches: z.number().int().nonnegative(),
  oldestUnclaimedWaitMs: z.number().nullable(),
  revokedGrants: z.number().int().nonnegative(),
  inDoubtBatches: z.number().int().nonnegative(),
  reviewedWork: z.object({
    awaiting: z.number().int().nonnegative(),
    replayed: z.number().int().nonnegative(),
    cleared: z.number().int().nonnegative(),
  }),
  correlatedTurnLatency: z.object({
    samples: z.number().int().nonnegative(),
    sumMs: z.number().nullable(),
    maxMs: z.number().nullable(),
    invalidSamples: z.number().int().nonnegative(),
  }),
  requestAttempts: z.object({
    sinceBoot: isoTime,
    rejectedRequestsByClass: z
      .record(z.string(), z.number().int().nonnegative())
      .describe(
        'Refused requests since boot by class: invalid, too_large, authority, conflict, ' +
          'manifest, rate_backlog, storage, unavailable and other.'
      ),
    replayRetentionResetResponses: z.number().int().nonnegative(),
  }),
});
