/**
 * Anonymous feature-usage reporter (DOR-315, ADR 260713-143958 Phase 3).
 *
 * Buffers curated product-usage events (from the shared registry in
 * `@dorkos/shared/telemetry-events`) and flushes them in small batches through
 * the telemetry dispatcher (`services/telemetry/sink`), which sends them to
 * dorkos.ai or wherever the operator pointed telemetry.
 *
 * Consent, exactly like the heartbeat and install channels:
 *   - `config.telemetry.usage` must be on (defaults `false`, opt-in), AND
 *   - no env kill switch is set (`resolveTelemetryConsent` folds in
 *     `DO_NOT_TRACK` / `DORKOS_TELEMETRY_DISABLED`), AND
 *   - the Tier 1 notice gate captured at boot is open (`decideTier1Boot`'s
 *     pre-notice `sendGate` snapshot, evaluated via the shared
 *     `hasTier1SendGate`) so a never-prompted install stays silent.
 * The call site (`index.ts`) resolves all three into the single `enabled`
 * boolean this module treats as the final word; `registerUsageReporter` is a
 * complete no-op (no timer, no id read, no network) when `enabled` is false.
 *
 * Debug mode (`DORKOS_TELEMETRY_DEBUG`) lives in the dispatcher, which prints
 * each batch instead of sending it.
 *
 * A daily cap ({@link USAGE_DAILY_CAP}) bounds how many events one install
 * sends per UTC day. Its count is kept in the funnel record
 * (`./funnel-state`), so a restart does not reset it. An event over the cap
 * is dropped whole and counted in a local log line only.
 *
 * Errors are swallowed everywhere — telemetry must never surface to the user or
 * destabilize the server.
 *
 * @module services/telemetry/reporters/usage-reporter
 */

import {
  TelemetryEventInputSchema,
  type TelemetryEvent,
  type TelemetryEventInput,
  type TelemetryEventName,
} from '@dorkos/shared/telemetry-events';
import { checkTelemetryPayload } from '@dorkos/shared/telemetry-registry';
import { workspaceSnapshotPersonSet } from '@dorkos/shared/telemetry-snapshot';

import { getOrCreateInstanceId } from '../../../lib/instance-id.js';
import { logger } from '../../../lib/logger.js';
import { deliverTelemetry } from '../sink/telemetry-dispatch.js';
import type { DeliverTelemetry } from '../sink/telemetry-kinds.js';
import {
  funnelStatePath,
  readFunnelState,
  recordRunEnded,
  updateFunnelState,
} from './funnel-state.js';

/** Default gap between automatic flushes (60s). */
export const USAGE_FLUSH_INTERVAL_MS = 60_000;

/**
 * Hard cap on the in-memory queue. If the endpoint is unreachable and events
 * pile up, the oldest are dropped past this bound so a wedged network can never
 * grow memory without limit. Usage events are best-effort; losing the tail of a
 * backlog is acceptable.
 */
export const USAGE_QUEUE_MAX = 500;

/** Max events sent in a single batch POST (matches the ingest's batch bound). */
export const USAGE_BATCH_MAX = 100;

/** Most usage events one install sends per UTC day. */
export const USAGE_DAILY_CAP = 60;

/**
 * The once-a-day events, outside the cap: each already sends at most once a
 * day, and counting them would let a busy day silence the daily count.
 */
const CAP_EXEMPT: ReadonlySet<TelemetryEventName> = new Set([
  'instance_active',
  'workspace_snapshot',
]);

/** A queued event: the caller-supplied half plus the capture timestamp. */
interface QueuedEvent {
  input: TelemetryEventInput;
  /** ISO-8601 instant captured when the event was enqueued (its true time). */
  timestamp: string;
}

/** Options for {@link registerUsageReporter}. */
export interface UsageReporterOptions {
  /**
   * The final consent word: `config.telemetry.usage` folded through
   * `resolveTelemetryConsent` (env kill switch) AND the captured Tier 1
   * notice gate (`decideTier1Boot().sendGate`). When false, registration is a
   * complete no-op.
   */
  enabled: boolean;
  /**
   * Live consent, read on every report and flush: the `telemetry.usage` setting
   * through the env kill switch, as it is NOW. `enabled` is only the boot-time
   * snapshot, so without this a person turning usage off mid-run would keep
   * sending until the next restart. Required, so no caller can leave it out.
   */
  isConsentLive: () => boolean;
  /**
   * Whether this computer's analytics may join a person in PostHog, read on
   * every flush: true only when it is linked to an account AND
   * `telemetry.linkAnalyticsToAccount` is on (through the env kill switch).
   * While false, or when it throws, every event carries
   * `$process_person_profile: false` so PostHog builds no person profile from
   * it (DOR-4989). Defaults to always-false.
   */
  isAnalyticsLinkedToAccount?: () => boolean;
  /** Resolved dorkHome path (for the anonymous instance id). */
  dorkHome: string;
  /** Current DorkOS version, stamped into every event's envelope. */
  dorkosVersion: string;
  /** Override the flush interval (tests). Defaults to {@link USAGE_FLUSH_INTERVAL_MS}. */
  flushIntervalMs?: number;
  /** Where batches go (tests). Defaults to {@link deliverTelemetry}. */
  deliver?: DeliverTelemetry;
  /** Clock override for the daily cap (tests). */
  now?: () => Date;
}

/** Live reporter state; `null` when not registered or consent is off. */
interface ReporterState {
  dorkHome: string;
  dorkosVersion: string;
  deliver: DeliverTelemetry;
  queue: QueuedEvent[];
  timer: NodeJS.Timeout | null;
  /** Cached anonymous instance id, resolved lazily on the first flush. */
  instanceId: string | null;
  /** Guards against overlapping async flushes. */
  flushing: boolean;
  /** See {@link UsageReporterOptions.isConsentLive}. */
  isConsentLive: () => boolean;
  /** See {@link UsageReporterOptions.isAnalyticsLinkedToAccount}. */
  isAnalyticsLinkedToAccount: () => boolean;
  /** Clock for the cap's UTC day. */
  now: () => Date;
  /** Today's cap count, loaded from the funnel record on the first event. */
  cap: { day: string; count: number } | null;
  /** Events the cap dropped today, for the local log line. */
  capDropped: number;
}

let state: ReporterState | null = null;

/**
 * Register the usage reporter for the lifetime of the server. No-op when
 * `options.enabled` is false — no timer is scheduled and nothing is read or
 * sent. When enabled, it starts an `unref()`ed flush interval so it never keeps
 * the process alive, and {@link reportUsageEvent} begins buffering events.
 *
 * Calling it again replaces any prior registration (the previous timer is
 * cleared), so a re-register cannot leak timers.
 *
 * @param options - Consent, identity, and delivery inputs.
 */
export function registerUsageReporter(options: UsageReporterOptions): void {
  // A re-register (or a disable) tears down any prior timer first.
  if (state?.timer) clearTimeout(state.timer);
  if (!options.enabled) {
    state = null;
    return;
  }

  state = {
    dorkHome: options.dorkHome,
    dorkosVersion: options.dorkosVersion,
    deliver: options.deliver ?? deliverTelemetry,
    queue: [],
    timer: null,
    instanceId: null,
    flushing: false,
    isConsentLive: options.isConsentLive,
    isAnalyticsLinkedToAccount: options.isAnalyticsLinkedToAccount ?? (() => false),
    now: options.now ?? (() => new Date()),
    cap: null,
    capDropped: 0,
  };

  const intervalMs = options.flushIntervalMs ?? USAGE_FLUSH_INTERVAL_MS;
  const tick = (): void => {
    void flushUsageEvents().finally(() => {
      // Re-arm only while still registered.
      if (state) {
        state.timer = setTimeout(tick, intervalMs);
        state.timer.unref();
      }
    });
  };
  state.timer = setTimeout(tick, intervalMs);
  state.timer.unref();

  logger.info('[Telemetry] Usage reporter registered (consent: opt-in, notice-gated)');
}

/**
 * Whether the reporter is registered with consent on, so an event reported now
 * can actually leave. Lets a producer that records "already sent" locally (the
 * install funnel) avoid marking an event sent that a disabled reporter dropped.
 */
export function isUsageReporterActive(): boolean {
  return state !== null && liveConsent(state);
}

/** Read live consent; a reader that throws counts as no. */
function liveConsent(s: ReporterState): boolean {
  try {
    return s.isConsentLive();
  } catch {
    return false;
  }
}

/** Read the account-link state; a reader that throws counts as not linked. */
function analyticsLinked(s: ReporterState): boolean {
  try {
    return s.isAnalyticsLinkedToAccount();
  } catch {
    return false;
  }
}

/**
 * Enqueue one product-usage event for the next flush. A no-op when the reporter
 * is not registered (consent off) or the event fails registry validation —
 * producers can call this unconditionally from anywhere in the app. Cheap and
 * synchronous: it only validates and appends.
 *
 * @param input - The `{ event, properties }` half; the envelope is filled at flush.
 */
export function reportUsageEvent(input: TelemetryEventInput): void {
  if (!state || !liveConsent(state)) return;
  // Defensive: the registry is the source of truth even though the input is
  // typed. A malformed event is dropped, never sent.
  const parsed = TelemetryEventInputSchema.safeParse(input);
  if (!parsed.success) return;
  if (!CAP_EXEMPT.has(parsed.data.event) && !withinDailyCap(state)) return;

  state.queue.push({ input: parsed.data, timestamp: new Date().toISOString() });
  // Bound the queue: drop the oldest overflow so a wedged endpoint can't grow
  // memory without limit.
  if (state.queue.length > USAGE_QUEUE_MAX) {
    state.queue.splice(0, state.queue.length - USAGE_QUEUE_MAX);
  }
}

/**
 * Count one event against today's cap, or refuse it when the cap is spent. The
 * count is read from the funnel record once, then written through on each
 * event, so a restart picks up where it left off and a new UTC day starts at
 * zero. A record that cannot be read or written never blocks an event, and
 * nothing here throws into the caller.
 */
function withinDailyCap(s: ReporterState): boolean {
  try {
    return countAgainstCap(s);
  } catch {
    return true;
  }
}

/** The body of {@link withinDailyCap}. */
function countAgainstCap(s: ReporterState): boolean {
  const today = s.now().toISOString().slice(0, 10);
  const file = funnelStatePath(s.dorkHome);
  if (s.cap === null || s.cap.day !== today) {
    const stored = readFunnelState(file);
    s.cap = { day: today, count: stored?.capDay === today ? stored.capCount : 0 };
    s.capDropped = 0;
  }
  if (s.cap.count >= USAGE_DAILY_CAP) {
    s.capDropped += 1;
    logger.debug(`[Telemetry] Daily usage cap reached; ${s.capDropped} dropped today`);
    return false;
  }
  s.cap.count += 1;
  const { day, count } = s.cap;
  updateFunnelState(file, () => ({ capDay: day, capCount: count }));
  return true;
}

/**
 * Flush queued events now: drain up to {@link USAGE_BATCH_MAX} into one batch
 * and hand it to the dispatcher. No-op when unregistered, already flushing, or the queue is empty. Errors are
 * swallowed; on a send failure the drained events are dropped (best-effort — we
 * do not re-queue, to avoid an unbounded retry backlog).
 *
 * Called on the interval and once more at graceful shutdown.
 */
export async function flushUsageEvents(): Promise<void> {
  const s = state;
  if (!s || s.flushing || s.queue.length === 0) return;
  // Consent withdrawn since these were queued: drop them, send nothing.
  if (!liveConsent(s)) {
    s.queue.length = 0;
    return;
  }
  s.flushing = true;
  try {
    const drained = s.queue.splice(0, USAGE_BATCH_MAX);

    // Resolve the anonymous instance id once and cache it.
    if (s.instanceId == null) {
      try {
        s.instanceId = await getOrCreateInstanceId(s.dorkHome);
      } catch {
        // Can't identify the install — drop this batch; a later flush retries.
        return;
      }
    }

    // Read at send time, so linking or unlinking mid-run takes effect on the
    // next flush. Anonymous unless the account link and its opt-in both hold.
    const anonymous = !analyticsLinked(s);
    const events: TelemetryEvent[] = [];
    for (const item of drained) {
      const candidate = {
        event: item.input.event,
        properties: sendTimeProperties(item.input, anonymous),
        distinctId: s.instanceId,
        timestamp: item.timestamp,
        dorkosVersion: s.dorkosVersion,
      };
      // The registry check (DOR-5001): a strict parse against this event's
      // entry; what it parsed is what is sent. A failure is dropped and
      // counted, never sent.
      const checked = checkTelemetryPayload(candidate.event, candidate);
      if (checked) events.push(checked);
    }
    if (events.length === 0) return;

    await s.deliver('events', events);
  } catch {
    // Telemetry must never fail user operations.
  } finally {
    if (state) state.flushing = false;
  }
}

/**
 * An event's properties as they leave. Anonymous: `$process_person_profile:
 * false`. Linked: unchanged, except `workspace_snapshot`, which also sets its
 * own bucket values on the person (DOR-5072) and nothing else.
 */
function sendTimeProperties(input: TelemetryEventInput, anonymous: boolean) {
  if (anonymous) return { ...input.properties, $process_person_profile: false as const };
  if (input.event === 'workspace_snapshot') {
    return { ...input.properties, $set: workspaceSnapshotPersonSet(input.properties) };
  }
  return input.properties;
}

/**
 * Stop the reporter and flush any remaining events. Called at graceful
 * shutdown so a clean exit doesn't drop the tail of the queue. Idempotent.
 */
export async function shutdownUsageReporter(): Promise<void> {
  if (!state) return;
  recordRunEnded(funnelStatePath(state.dorkHome));
  if (state.timer) {
    clearTimeout(state.timer);
    state.timer = null;
  }
  await flushUsageEvents();
  state = null;
}
