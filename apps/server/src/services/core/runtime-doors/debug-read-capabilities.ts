/**
 * The operator's diagnostic reads as capabilities the mount serves, on the
 * paths they always had (ADR 261123-170830, DOR-4978). The in-memory truths an
 * incident asks about, readable without a restart:
 *
 * | Capability                    | Path                                       |
 * | ----------------------------- | ------------------------------------------ |
 * | `debug.dispatches`            | `GET /api/debug/dispatches`                |
 * | `debug.refusals`              | `GET /api/debug/refusals`                  |
 * | `debug.phantom_cancellations` | `GET /api/debug/phantom-cancellations`     |
 * | `debug.projectors`            | `GET /api/debug/projectors`                |
 * | `debug.room_bindings`         | `GET /api/debug/rooms/{roomId}/bindings`   |
 * | `debug.relay_trace`           | `GET /api/debug/relay/traces/{traceId}`    |
 * | `debug.doc_channel_metrics`   | `GET /api/debug/doc-channels`              |
 *
 * ## Who may read them: the hand routes' readers
 *
 * They are on every server, behind the `/api` chain's host guard and session
 * gate with no carve-out: an env switch would make them unavailable in the one
 * situation they exist for, since turning one on needs a restart and a restart
 * destroys the state you wanted to read. Any caller may read the first six, as
 * before; the dispatch, refusal and projector lists keep only rows about no
 * chat, or about a chat the caller may read, and the owner gets every row. The
 * document metrics are the owner's alone: a person, never an agent, an
 * approval token or an API key, and where the gate asks for a credential, the
 * owner's own browser session (`context.request.accountOwner`, the bar the
 * hand route ran). No capability bar says exactly that, so the handler keeps it.
 *
 * Every answer is ids, counts, coarse enums and ISO timestamps. The reads run
 * on this computer and are wired in by the composition layer
 * ({@link setDebugReader}, `routes/debug.ts`), so this front-door module
 * imports no room, session or relay code.
 *
 * @module services/core/runtime-doors/debug-read-capabilities
 */
import { z } from 'zod';

import {
  CapabilityToolError,
  defineCapability,
  type CapabilityDomain,
} from '../capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../capabilities/index.js';
import { COMPUTER_READ_SENTENCES as SAYS } from './runtime-read-refusals.js';
import {
  DISPATCH_RING_SIZE,
  DispatchesSchema,
  DocChannelMetricsSchema,
  PHANTOM_RING_SIZE,
  PhantomCancellationsSchema,
  ProjectorsSchema,
  RefusalsSchema,
  RelayTraceSchema,
  RingLimitInputSchema,
  RoomBindingsSchema,
} from './debug-read-schemas.js';

/**
 * What the diagnostic reads ask this computer. Each part degrades on its own:
 * a subsystem that is missing or mid-crash answers empty, never a failure.
 * A `limit` is the raw query value; the reader clamps it to its ring.
 */
export interface DebugReader {
  /**
   * The room claims and holds now, and the recent dispatches this caller may read.
   *
   * @param limit - The raw `?limit=`.
   * @param context - Who calls.
   */
  dispatches(
    limit: string | undefined,
    context: CapabilityHandlerContext
  ): z.infer<typeof DispatchesSchema>;
  /**
   * The recent refusals this caller may read.
   *
   * @param limit - The raw `?limit=`.
   * @param context - Who calls.
   */
  refusals(
    limit: string | undefined,
    context: CapabilityHandlerContext
  ): z.infer<typeof RefusalsSchema>;
  /**
   * The phantom-cancellation counts and recent batches, whoever asks.
   *
   * @param limit - The raw `?limit=`.
   */
  phantomCancellations(limit: string | undefined): z.infer<typeof PhantomCancellationsSchema>;
  /**
   * The live chat streams this caller may read.
   *
   * @param context - Who calls.
   */
  projectors(context: CapabilityHandlerContext): z.infer<typeof ProjectorsSchema>;
  /**
   * Whether each of a room's chats still has its conversation.
   *
   * @param roomId - The room; an unknown one answers no bindings.
   */
  roomBindings(roomId: string): Promise<z.infer<typeof RoomBindingsSchema>>;
  /**
   * Every step of one delivery.
   *
   * @param traceId - The delivery's trace id.
   */
  relayTrace(traceId: string): z.infer<typeof RelayTraceSchema>;
  /** The document channels' metrics; throws when they cannot be read or are not set up. */
  docChannelMetrics(): z.infer<typeof DocChannelMetricsSchema>;
}

/** Set by the running server; absent, every read says DorkOS is still starting. */
let reader: DebugReader | undefined;

/**
 * Teach the diagnostic reads where to read.
 *
 * @param next - The reader; `undefined` leaves the reads answering that DorkOS is starting.
 */
export function setDebugReader(next: DebugReader | undefined): void {
  reader = next;
}

/** The reader, or the refusal for a server that has not wired one. */
function readerOf(): DebugReader {
  if (!reader) {
    throw new CapabilityToolError({ code: 'COMPUTER_READS_UNAVAILABLE', error: SAYS.notReady });
  }
  return reader;
}

/** Why these reads need no permission area. */
const AREA_NOTE = 'reading this computer’s own counts and statuses';

/** Said on every read that filters rows by the reader. */
const READER =
  'The owner gets every row. Any other caller gets only rows about no chat, or about a chat ' +
  'it may read.';

/** `debug.dispatches`: who is working now, and what ran recently. */
const dispatchesCapability = defineCapability({
  id: 'debug.dispatches',
  title: 'Read who is working now, and what ran recently',
  description:
    'The room claims held now, the messages waiting behind another room’s turn, and the ' +
    `most recent dispatches, newest first (at most ${DISPATCH_RING_SIZE}, kept in memory ` +
    'until restart). A part that cannot be read comes back empty. ' +
    READER,
  tier: 'observe',
  area: null,
  areaNote: AREA_NOTE,
  input: RingLimitInputSchema,
  output: DispatchesSchema,
  surfaces: { http: { method: 'get', path: '/api/debug/dispatches' } },
  invoke: async (_deps, { limit }, context) => readerOf().dispatches(limit, context),
});

/** `debug.refusals`: what DorkOS recently declined to do. */
const refusalsCapability = defineCapability({
  id: 'debug.refusals',
  title: 'Read what DorkOS recently declined to do',
  description:
    `The most recent refusals, newest first (at most ${DISPATCH_RING_SIZE}, kept in memory ` +
    'until restart). Ids and a reason code only; the detail stays in the log. ' +
    READER,
  tier: 'observe',
  area: null,
  areaNote: AREA_NOTE,
  input: RingLimitInputSchema,
  output: RefusalsSchema,
  surfaces: { http: { method: 'get', path: '/api/debug/refusals' } },
  invoke: async (_deps, { limit }, context) => readerOf().refusals(limit, context),
});

/** `debug.phantom_cancellations`: how often Claude Code cancelled its own tool calls. */
const phantomCancellationsCapability = defineCapability({
  id: 'debug.phantom_cancellations',
  title: 'Read how often Claude Code cancelled its own tool calls',
  description:
    'Counts since this process started of tool calls the Claude Code CLI cancelled on its own, ' +
    `with no stop or deny behind them, and the most recent batches (at most ${PHANTOM_RING_SIZE}). ` +
    'Every row is returned, whoever asks.',
  tier: 'observe',
  area: null,
  areaNote: AREA_NOTE,
  input: RingLimitInputSchema,
  output: PhantomCancellationsSchema,
  surfaces: { http: { method: 'get', path: '/api/debug/phantom-cancellations' } },
  invoke: async (_deps, { limit }) => readerOf().phantomCancellations(limit),
});

/** `debug.projectors`: the live chat streams in memory. */
const projectorsCapability = defineCapability({
  id: 'debug.projectors',
  title: 'Read the live chat streams in memory',
  description:
    'One row per chat stream this computer holds in memory now, with its counters. ' + READER,
  tier: 'observe',
  area: null,
  areaNote: AREA_NOTE,
  input: z.object({}),
  output: ProjectorsSchema,
  surfaces: { http: { method: 'get', path: '/api/debug/projectors' } },
  invoke: async (_deps, _input, context) => readerOf().projectors(context),
});

/** `debug.room_bindings`: whether a room's chats still have their conversations. */
const roomBindingsCapability = defineCapability({
  id: 'debug.room_bindings',
  title: 'Check that a room’s chats still have their conversations',
  description:
    'For each agent chat bound to the room: the canonical answer the doctor gives, the raw ' +
    'look for the file under every project folder, and why the two differ. An unknown room ' +
    'answers an empty list. No path or error text is returned.',
  tier: 'observe',
  area: null,
  areaNote: AREA_NOTE,
  input: z.object({ roomId: z.string().describe('The room.') }),
  output: RoomBindingsSchema,
  surfaces: { http: { method: 'get', path: '/api/debug/rooms/{roomId}/bindings' } },
  invoke: async (_deps, { roomId }) => readerOf().roomBindings(roomId),
});

/** `debug.relay_trace`: every step of one delivery. */
const relayTraceCapability = defineCapability({
  id: 'debug.relay_trace',
  title: 'Read every step of one delivery',
  description:
    'For an operator mid-incident. Each step names its message, address, status and times, ' +
    'and only whether it failed: an error’s own text never leaves the server. ' +
    '`available` is false when delivery tracing is off here.',
  tier: 'observe',
  area: null,
  areaNote: AREA_NOTE,
  input: z.object({ traceId: z.string().describe('The delivery’s trace id.') }),
  output: RelayTraceSchema,
  surfaces: { http: { method: 'get', path: '/api/debug/relay/traces/{traceId}' } },
  invoke: async (_deps, { traceId }) => readerOf().relayTrace(traceId),
});

/** The refusal for metrics that cannot be read, or are not set up. */
const metricsUnavailable = () =>
  new CapabilityToolError({
    code: 'DEBUG_DOC_METRICS_UNAVAILABLE',
    error: SAYS.docMetricsUnavailable,
  });

/** `debug.doc_channel_metrics`: the document channels' metrics, for the owner. */
const docChannelMetricsCapability = defineCapability({
  id: 'debug.doc_channel_metrics',
  title: 'Read the document channels’ metrics',
  description:
    'Counts of the document channels’ kept batches by state, how long the oldest waits, ' +
    'reviewed work and turn timing, plus refused requests since boot. Only the owner may ' +
    'read it: a person, never an agent, approval token or API key; and where the gate asks ' +
    'for a credential, the owner’s own signed-in browser.',
  tier: 'observe',
  area: null,
  areaNote: AREA_NOTE,
  input: z.object({}),
  output: DocChannelMetricsSchema,
  httpErrors: {
    403: { description: '`owner_only`: only the owner can read document metrics.' },
    503: {
      description: '`temporarily_unavailable`: the metrics could not be read, or are not set up.',
    },
  },
  surfaces: { http: { method: 'get', path: '/api/debug/doc-channels' } },
  invoke: async (_deps, _input, context) => {
    // The hand route's bar, asked first: an owner lookup that fails is the
    // unavailable answer, as it was there.
    let owner: boolean;
    try {
      owner = context.request?.accountOwner === true;
    } catch {
      throw metricsUnavailable();
    }
    if (!owner) {
      throw new CapabilityToolError({
        code: 'DEBUG_DOC_METRICS_OWNER_ONLY',
        error: SAYS.docMetricsOwnerOnly,
      });
    }
    const read = readerOf();
    try {
      return read.docChannelMetrics();
    } catch {
      throw metricsUnavailable();
    }
  },
});

/** The diagnostic reads, in the order the mount serves them; part of the `debug` domain. */
export const debugReadCapabilities: CapabilityDomain['capabilities'] = [
  dispatchesCapability,
  refusalsCapability,
  phantomCancellationsCapability,
  projectorsCapability,
  roomBindingsCapability,
  relayTraceCapability,
  docChannelMetricsCapability,
];
