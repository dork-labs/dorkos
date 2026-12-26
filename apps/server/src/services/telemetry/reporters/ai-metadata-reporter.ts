/**
 * Opt-in AI-run metadata reporter (DOR-319, ADR 260713-143958 Phase 7 — the
 * Tier 2 bridge).
 *
 * Buffers one PostHog-native `$ai_generation` event per completed runtime turn,
 * and for a sample of turns a PostHog AI trace around it (`$ai_trace` plus one
 * `$ai_span` per tool call, DOR-5005, built in `./ai-trace-events`), and
 * flushes them in small batches through the telemetry dispatcher
 * (`services/telemetry/sink`), the same pipe the usage and `$exception` events
 * ride, so no vendor SDK is ever embedded in a client.
 *
 * This is a thin SIBLING of the usage reporter, not a rider on its queue, on
 * purpose:
 *   - These are `$`-prefixed PostHog-native events OUTSIDE the curated
 *     `TelemetryEventSchema` union (exactly like `$exception`, which also has its
 *     own sender), so it can't validate through the usage queue.
 *   - It is gated by a DIFFERENT, independently-toggleable consent channel
 *     (`telemetry.aiMetadata`, opt-in) than the usage channel
 *     (`telemetry.usage`, Tier 1, opt-in, default off) — coupling them would leak one
 *     consent choice into the other.
 *
 * Consent (folded into the single `enabled` boolean by the caller):
 *   - `config.telemetry.aiMetadata` must be on (defaults FALSE — the user
 *     turning it on IS the explicit opt-in), AND
 *   - no env kill switch is set (`resolveTelemetryConsent` folds in
 *     `DO_NOT_TRACK` / `DORKOS_TELEMETRY_DISABLED`).
 * The Tier 1 notice gate does NOT apply — this is opt-in, so the choice is the
 * consent. When `enabled` is false, registration is a complete no-op (no timer,
 * no bridge install, no network) and the observability bridge stays uninstalled,
 * so the runtime-wrap seam never even harvests.
 *
 * Debug mode (`DORKOS_TELEMETRY_DEBUG`) lives in the dispatcher, which prints
 * each batch instead of sending it. Errors are swallowed everywhere — telemetry
 * must never surface to the user.
 *
 * @module services/telemetry/reporters/ai-metadata-reporter
 */
import { randomUUID } from 'crypto';

import { TELEMETRY_EVENT_BATCH_MAX } from '@dorkos/shared/telemetry-events';
import { checkTelemetryPayload } from '@dorkos/shared/telemetry-registry';

import type { AiTurnMetadata } from '../index.js';
import { setAiMetadataBridge } from '../index.js';
import {
  getOrCreateTelemetryId,
  onTelemetryIdChange,
  sendUnderTelemetryId,
} from '../../../lib/identity/telemetry-id.js';
import { logger } from '../../../lib/logger.js';
import { deliverTelemetry } from '../sink/telemetry-dispatch.js';
import type { DeliverTelemetry } from '../sink/telemetry-kinds.js';
import {
  AI_TRACE_SAMPLE_RATE,
  buildAiTurnEvents,
  sampleAiTrace,
  type QueuedAiTurn,
} from './ai-trace-events.js';
import { funnelStatePath, readFunnelState, updateFunnelState } from './funnel-state.js';

/** Default gap between automatic flushes (60s), matching the usage reporter. */
export const AI_METADATA_FLUSH_INTERVAL_MS = 60_000;

/**
 * Hard cap on the in-memory queue, in events. If the endpoint is unreachable
 * and turns pile up, the oldest turns are dropped past this bound so a wedged
 * network can never grow memory without limit. Metadata is best-effort; losing
 * the tail is fine.
 */
export const AI_METADATA_QUEUE_MAX = 500;

/**
 * Max events in one flush and in one batch POST: the ingest's own bound, so a
 * batch never carries an event it would ignore. A flush takes whole turns
 * until their events would pass it; a lone turn over it still goes, in more POSTs.
 */
export const AI_METADATA_BATCH_MAX = TELEMETRY_EVENT_BATCH_MAX;

/**
 * How many events a queued turn sends: its `$ai_generation`, and for a
 * sampled turn its `$ai_trace` and one `$ai_span` per tool call.
 */
function turnEventCount(turn: QueuedAiTurn): number {
  return turn.traceId === null ? 1 : 2 + turn.metadata.toolCalls.length;
}

/**
 * How many turns from the front of `queue` the next flush takes: whole turns
 * while their events fit {@link AI_METADATA_BATCH_MAX}, and always at least one.
 */
function turnsForOneFlush(queue: readonly QueuedAiTurn[]): number {
  let events = 0;
  let turns = 0;
  for (const turn of queue) {
    events += turnEventCount(turn);
    if (turns > 0 && events > AI_METADATA_BATCH_MAX) break;
    turns += 1;
  }
  return turns;
}

/**
 * Most sampled traces one install sends in a UTC day, failed turns included.
 * Past it a turn still sends its `$ai_generation`, just no trace. Counted in
 * the telemetry funnel record, so a restart does not reset it.
 */
const AI_TRACE_DAILY_CAP = 50;

/** Options for {@link registerAiMetadataReporter}. */
export interface AiMetadataReporterOptions {
  /**
   * The final consent word: `config.telemetry.aiMetadata` folded through
   * `resolveTelemetryConsent` (env kill switch). When false, registration is a
   * complete no-op and the observability bridge is torn down.
   */
  enabled: boolean;
  /**
   * Live consent, read on every report and flush: `telemetry.aiMetadata`
   * through the env kill switch, as it is NOW. `enabled` is only the boot-time
   * snapshot, so without this turning the channel off mid-run would keep it
   * sending until the next restart (DOR-4406). A reader that throws counts as
   * no. Required, so no caller can leave it out.
   */
  isConsentLive: () => boolean;
  /** Resolved dorkHome path (for the anonymous per-install instance id). */
  dorkHome: string;
  /** Current DorkOS version, stamped into every event's envelope. */
  dorkosVersion: string;
  /** Override the flush interval (tests). Defaults to {@link AI_METADATA_FLUSH_INTERVAL_MS}. */
  flushIntervalMs?: number;
  /** Where batches go (tests). Defaults to {@link deliverTelemetry}. */
  deliver?: DeliverTelemetry;
  /** Share of turns that send a trace (tests). Defaults to {@link AI_TRACE_SAMPLE_RATE}. */
  traceSampleRate?: number;
  /** Random source for the sample (tests). Defaults to `Math.random`. */
  random?: () => number;
  /** Clock for the daily trace cap (tests). */
  now?: () => Date;
}

/** Live reporter state; `null` when not registered or consent is off. */
interface ReporterState {
  dorkHome: string;
  dorkosVersion: string;
  deliver: DeliverTelemetry;
  /** See {@link AiMetadataReporterOptions.isConsentLive}. */
  isConsentLive: () => boolean;
  traceSampleRate: number;
  random: () => number;
  now: () => Date;
  /** Today's trace count, read from the funnel record once a day. */
  traceCap: { day: string; count: number; dropped: number } | null;
  queue: QueuedAiTurn[];
  timer: NodeJS.Timeout | null;
  /** Cached usage-data id, resolved lazily on a flush; cleared when it changes. */
  instanceId: string | null;
  /** Bumped on every usage-data id change, so a flush in flight drops its batch. */
  idGeneration: number;
  /** Stops listening for usage-data id changes. */
  stopIdListener: () => void;
  /** Guards against overlapping async flushes. */
  flushing: boolean;
}

let state: ReporterState | null = null;

/**
 * Register the AI-metadata reporter for the lifetime of the server, and install
 * (or, when disabled, clear) the observability bridge that feeds it. No-op when
 * `options.enabled` is false — no timer is scheduled, the bridge stays null (so
 * the runtime-wrap seam never harvests for the bridge), and nothing is read or
 * sent. When enabled, it starts an `unref()`ed flush interval so it never keeps
 * the process alive, and installs {@link reportAiTurn} as the bridge sink.
 *
 * Calling it again replaces any prior registration (the previous timer is
 * cleared, the bridge is reinstalled), so a re-register cannot leak timers.
 *
 * @param options - Consent, identity, and delivery inputs.
 */
export function registerAiMetadataReporter(options: AiMetadataReporterOptions): void {
  // A re-register (or a disable) tears down any prior timer + bridge first.
  if (state?.timer) clearTimeout(state.timer);
  state?.stopIdListener();
  if (!options.enabled) {
    state = null;
    setAiMetadataBridge(null);
    return;
  }

  const s: ReporterState = {
    dorkHome: options.dorkHome,
    dorkosVersion: options.dorkosVersion,
    deliver: options.deliver ?? deliverTelemetry,
    isConsentLive: options.isConsentLive,
    traceSampleRate: options.traceSampleRate ?? AI_TRACE_SAMPLE_RATE,
    random: options.random ?? Math.random,
    now: options.now ?? (() => new Date()),
    traceCap: null,
    queue: [],
    timer: null,
    instanceId: null,
    idGeneration: 0,
    // A new usage-data id (DOR-5010): nothing queued under the old one may
    // leave under either id.
    stopIdListener: onTelemetryIdChange(() => {
      s.queue.length = 0;
      s.instanceId = null;
      s.idGeneration += 1;
    }),
    flushing: false,
  };
  state = s;

  const intervalMs = options.flushIntervalMs ?? AI_METADATA_FLUSH_INTERVAL_MS;
  const tick = (): void => {
    void flushAiMetadata().finally(() => {
      if (state) {
        state.timer = setTimeout(tick, intervalMs);
        state.timer.unref();
      }
    });
  };
  state.timer = setTimeout(tick, intervalMs);
  state.timer.unref();

  // Install the bridge so the runtime-wrap seam hands us each completed turn.
  setAiMetadataBridge(reportAiTurn);

  logger.info('[Telemetry] AI-metadata reporter registered (opt-in)');
}

/** Read live consent; a reader that throws counts as no. */
function liveConsent(s: ReporterState): boolean {
  try {
    return s.isConsentLive();
  } catch {
    return false;
  }
}

/**
 * Count one trace against today's allowance, or refuse it when the allowance
 * is spent. Read from the funnel record once a day, written through on each
 * trace. A record that cannot be read or written never blocks a trace.
 */
function withinTraceCap(s: ReporterState): boolean {
  try {
    const today = s.now().toISOString().slice(0, 10);
    const file = funnelStatePath(s.dorkHome);
    if (!s.traceCap || s.traceCap.day !== today) {
      const stored = readFunnelState(file);
      const count = stored?.aiTraceCapDay === today ? stored.aiTraceCapCount : 0;
      s.traceCap = { day: today, count, dropped: 0 };
    }
    const cap = s.traceCap;
    if (cap.count >= AI_TRACE_DAILY_CAP) {
      cap.dropped += 1;
      logger.debug(`[Telemetry] Daily AI trace cap reached; ${cap.dropped} left untraced today`);
      return false;
    }
    cap.count += 1;
    updateFunnelState(file, () => ({ aiTraceCapDay: cap.day, aiTraceCapCount: cap.count }));
    return true;
  } catch {
    return true;
  }
}

/**
 * Enqueue one completed turn's metadata for the next flush, and decide here
 * whether it sends a trace: sampled ({@link sampleAiTrace}) and under the
 * daily cap. Installed as the observability bridge sink; a no-op when the
 * reporter is not registered. Synchronous and cheap.
 *
 * @param metadata - The non-content turn metadata harvested at the runtime seam.
 */
export function reportAiTurn(metadata: AiTurnMetadata): void {
  if (!state || !liveConsent(state)) return;
  const traced =
    sampleAiTrace(metadata.failed, state.traceSampleRate, state.random) && withinTraceCap(state);
  state.queue.push({
    metadata,
    timestamp: new Date().toISOString(),
    traceId: traced ? randomUUID() : null,
  });
  let queued = 0;
  for (const turn of state.queue) queued += turnEventCount(turn);
  // Oldest turns go first, but never the turn just queued.
  while (queued > AI_METADATA_QUEUE_MAX && state.queue.length > 1) {
    queued -= turnEventCount(state.queue.shift() as QueuedAiTurn);
  }
}

/**
 * Flush queued turns now: drain whole turns holding up to
 * {@link AI_METADATA_BATCH_MAX} events, build their events, and hand them to
 * the dispatcher in batches of at most {@link AI_METADATA_BATCH_MAX}. No-op when unregistered, already flushing, or
 * the queue is empty. Errors are swallowed; on a send failure the drained
 * events are dropped (best-effort).
 *
 * Called on the interval and once more at graceful shutdown.
 */
export async function flushAiMetadata(): Promise<void> {
  const s = state;
  if (!s || s.flushing || s.queue.length === 0) return;
  // Consent withdrawn since these were queued: drop them, send nothing.
  if (!liveConsent(s)) {
    s.queue.length = 0;
    return;
  }
  s.flushing = true;
  const generation = s.idGeneration;
  try {
    const drained = s.queue.splice(0, turnsForOneFlush(s.queue));

    if (s.instanceId == null) {
      try {
        const id = await getOrCreateTelemetryId(s.dorkHome);
        // Cache it only if it didn't change while reading, so a stale id never sticks.
        if (s.idGeneration === generation) s.instanceId = id;
      } catch {
        // Can't identify the install — drop this batch; a later flush retries.
        return;
      }
    }
    // The id changed mid-flush: this batch was queued under the old one.
    const distinctId = s.instanceId;
    if (s.idGeneration !== generation || distinctId == null) return;

    const events: unknown[] = [];
    for (const turn of drained) {
      for (const { name, payload } of buildAiTurnEvents(turn, distinctId, s.dorkosVersion)) {
        // The registry check (DOR-5001) is the send-side no-content contract: a
        // malformed event, or one from a runtime it does not list, is dropped and
        // counted, never sent.
        const checked = checkTelemetryPayload(name, payload);
        if (checked) events.push(checked);
      }
    }
    for (let i = 0; i < events.length; i += AI_METADATA_BATCH_MAX) {
      if (s.idGeneration !== generation) return;
      // A forget waits for a send under way, and this waits for a forget that is asking.
      await sendUnderTelemetryId(distinctId, async () => {
        if (liveConsent(s)) await s.deliver('events', events.slice(i, i + AI_METADATA_BATCH_MAX));
      });
    }
  } catch {
    // Telemetry must never fail user operations.
  } finally {
    if (state) state.flushing = false;
  }
}

/**
 * Stop the reporter, clear the bridge, and flush any remaining events. Called at
 * graceful shutdown so a clean exit doesn't drop the tail of the queue.
 * Idempotent.
 */
export async function shutdownAiMetadataReporter(): Promise<void> {
  if (!state) return;
  if (state.timer) {
    clearTimeout(state.timer);
    state.timer = null;
  }
  setAiMetadataBridge(null);
  // One flush takes at most one batch of events, so drain the whole queue.
  // Each flush takes at least one turn; the bound only stops a stuck loop.
  for (let i = 0; i < AI_METADATA_QUEUE_MAX && state?.queue.length && !state.flushing; i += 1) {
    await flushAiMetadata();
  }
  state?.stopIdListener();
  state = null;
}
