/**
 * The operator's debug reads (`GET /api/debug/*`, `routes/debug.ts`), in the
 * internal part of the API document. These entries describe what the routes
 * answer; they validate nothing.
 *
 * Every read here is always mounted and rides the session gate like any other
 * `/api` route. Each answers ids, counts, coarse enums and ISO timestamps only:
 * no message text, prompts, file paths or agent-written strings.
 *
 * @module services/core/openapi/host/debug-openapi
 */
import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import { SessionLifecycleSchema } from '@dorkos/shared/schemas';
import { INTERNAL_ERROR_RESPONSE, problemResponse } from '../problem-openapi.js';
import type { RefusalReason } from '../../../observability/refusals.js';

/** Mirrors `DISPATCH_BUFFER_SIZE` (`services/observability/dispatch-buffers.ts`). */
const DISPATCH_BUFFER_SIZE = 256;
/** Mirrors `PHANTOM_BUFFER_SIZE` (`services/observability/phantom-cancellations.ts`). */
const PHANTOM_BUFFER_SIZE = 64;

const TAGS = ['Debug'];

/** Said on every read that filters rows by the reader. */
const READER =
  'The owner gets every row. Any other caller gets only rows about no chat, or about a chat ' +
  'it may read.';

const limitQuery = z.object({
  limit: z
    .string()
    .optional()
    .describe(
      `How many recent rows to return; default 50. Clamped to 1-${DISPATCH_BUFFER_SIZE}, ` +
        'never refused: a value that is not a number reads as the default.'
    ),
});

const isoTime = z.string().describe('ISO 8601.');
const DispatchOriginSchema = z
  .enum(['room', 'session', 'task', 'relay', 'queue-recovery'])
  .describe('Where the dispatch came from, for grouping.');

const RecentDispatchSchema = z
  .object({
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
  })
  .openapi('DebugRecentDispatch');

const ActiveClaimSchema = z
  .object({
    roomId: z.string(),
    authorId: z.string(),
    entryId: z.string(),
    cascadeRoot: z.string(),
    dispatchId: z.string(),
    claimedAt: isoTime,
    heldMs: z.number().describe('How long the claim has been held, at the moment of the read.'),
    pastDeadline: z.boolean().describe('The room stopped waiting, but the turn still runs.'),
  })
  .openapi('DebugActiveClaim');

const HeldMessageSchema = z
  .object({
    roomId: z.string(),
    authorId: z.string(),
    entryId: z.string(),
    behindRoomId: z.string().describe('The room whose turn is in the way.'),
    since: isoTime,
    heldMs: z.number().describe('How long the message has waited, at the moment of the read.'),
  })
  .openapi('DebugHeldMessage');

/** Every reason DorkOS gives (`services/observability/refusals.ts`); a new one fails to compile here. */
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
  session_failed: true,
  rate_limited: true,
  budget_exceeded: true,
  delivery_failed: true,
  empty_content: true,
};
const refusalReasons = Object.keys(REFUSAL_REASONS) as [RefusalReason, ...RefusalReason[]];

const RecentRefusalSchema = z
  .object({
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
  })
  .openapi('DebugRecentRefusal');

const PhantomRecordSchema = z
  .object({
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
  })
  .openapi('DebugPhantomCancellation');

const ProjectorSchema = z
  .object({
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
  })
  .openapi('DebugProjector');

const RoomBindingSchema = z
  .object({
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
      .describe(
        'Why the two answers differ, or `null` when reading them together misleads nobody.'
      ),
  })
  .openapi('DebugRoomBinding');

const DocChannelMetricsSchema = z
  .object({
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
  })
  .openapi('DebugDocChannelMetrics');

const ok = (description: string, schema: z.ZodType) => ({
  description,
  content: { 'application/json': { schema } },
});

/** The reads of the two rings and the live claim map. */
function registerRingReads(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'get',
    path: '/api/debug/dispatches',
    tags: TAGS,
    summary: 'Read who is working now, and what ran recently',
    description:
      'The room claims held now, the messages waiting behind another room’s turn, and the ' +
      `most recent dispatches, newest first (at most ${DISPATCH_BUFFER_SIZE}, kept in memory ` +
      'until restart). A part that cannot be read comes back empty. ' +
      READER,
    request: { query: limitQuery },
    responses: {
      200: ok(
        'Claims, holds and recent dispatches',
        z.object({
          claims: z.array(ActiveClaimSchema),
          holds: z.array(HeldMessageSchema),
          recent: z.array(RecentDispatchSchema).describe('Newest first.'),
        })
      ),
      500: INTERNAL_ERROR_RESPONSE,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/debug/refusals',
    tags: TAGS,
    summary: 'Read what DorkOS recently declined to do',
    description:
      `The most recent refusals, newest first (at most ${DISPATCH_BUFFER_SIZE}, kept in memory ` +
      'until restart). Ids and a reason code only; the detail stays in the log. ' +
      READER,
    request: { query: limitQuery },
    responses: {
      200: ok(
        'Recent refusals',
        z.object({ refusals: z.array(RecentRefusalSchema).describe('Newest first.') })
      ),
      500: INTERNAL_ERROR_RESPONSE,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/debug/phantom-cancellations',
    tags: TAGS,
    summary: 'Read how often Claude Code cancelled its own tool calls',
    description:
      'Counts since this process started of tool calls the Claude Code CLI cancelled on its own, ' +
      `with no stop or deny behind them, and the most recent batches (at most ${PHANTOM_BUFFER_SIZE}). ` +
      'Every row is returned, whoever asks.',
    request: { query: limitQuery },
    responses: {
      200: ok(
        'The counts and recent batches',
        z.object({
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
        })
      ),
      500: INTERNAL_ERROR_RESPONSE,
    },
  });
}

/**
 * Register the debug reads that are hand routes.
 *
 * @param registry - The OpenAPI registry.
 */
export function registerDebugOpenApi(registry: OpenAPIRegistry): void {
  registerRingReads(registry);

  registry.registerPath({
    method: 'get',
    path: '/api/debug/projectors',
    tags: TAGS,
    summary: 'Read the live chat streams in memory',
    description:
      'One row per chat stream this computer holds in memory now, with its counters. ' + READER,
    responses: {
      200: ok('The live chat streams', z.object({ projectors: z.array(ProjectorSchema) })),
      500: INTERNAL_ERROR_RESPONSE,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/debug/rooms/{roomId}/bindings',
    tags: TAGS,
    summary: 'Check that a room’s chats still have their conversations',
    description:
      'For each agent chat bound to the room: the canonical answer the doctor gives, the raw ' +
      'look for the file under every project folder, and why the two differ. An unknown room ' +
      'answers an empty list. No path or error text is returned.',
    request: { params: z.object({ roomId: z.string().describe('The room.') }) },
    responses: {
      200: ok('The room’s bindings', z.object({ bindings: z.array(RoomBindingSchema) })),
      500: INTERNAL_ERROR_RESPONSE,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/debug/doc-channels',
    tags: TAGS,
    summary: 'Read the document channels’ metrics',
    description:
      'Counts of the document channels’ kept batches by state, how long the oldest waits, ' +
      'reviewed work and turn timing, plus refused requests since boot. Only the owner may ' +
      'read it: a person, never an agent, approval token or API key; and where the gate asks ' +
      'for a credential, the owner’s own signed-in browser.',
    responses: {
      200: ok('The metrics', DocChannelMetricsSchema),
      403: problemResponse('`owner_only`: only the owner can read document metrics'),
      503: problemResponse(
        '`temporarily_unavailable`: the metrics could not be read, or are not set up'
      ),
    },
  });
}
