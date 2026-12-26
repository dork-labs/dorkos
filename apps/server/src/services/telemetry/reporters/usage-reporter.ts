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
 * Daily allowances (`./usage-allowances`) bound how many events one install
 * sends per UTC day: a shared one, and separate ones for the chatty events,
 * the rare product events and a few others, so no kind of event can silence
 * another. An event over its allowance is dropped whole and counted in one
 * local info line a day; nothing is sent about it.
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
} from '@dorkos/shared/telemetry-events';
import { checkTelemetryPayload } from '@dorkos/shared/telemetry-registry';
import { workspaceSnapshotPersonSet } from '@dorkos/shared/telemetry-snapshot';
import {
  GROUP_IDENTIFY_EVENT,
  type InstallGroupIdentifyEvent,
  type InstallGroupSet,
} from '@dorkos/shared/telemetry-group-identify';

import {
  accountLinkHeldUntilNextLink,
  getOrCreateTelemetryId,
  onTelemetryIdChange,
  sendUnderTelemetryId,
  telemetryIdLinkedAs,
} from '../../../lib/identity/telemetry-id.js';
import { logger } from '../../../lib/logger.js';
import { deliverTelemetry } from '../sink/telemetry-dispatch.js';
import type { DeliverTelemetry } from '../sink/telemetry-kinds.js';
import { funnelStatePath, recordRunEnded } from './funnel-state.js';
import { dueGroupIdentify, forgetGroupIdentified, markGroupIdentified } from './install-group.js';
import {
  admitUsageEvent,
  createAllowanceState,
  logDroppedUsageEvents,
  type AllowanceState,
} from './usage-allowances.js';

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
  /**
   * This install's group facts (`./install-group`), read on a linked flush to
   * decide whether a `$groupidentify` is due (DOR-5009). Left out, or when it
   * throws, no `$groupidentify` is sent; events still carry `$groups`.
   */
  installGroupFacts?: () => InstallGroupSet;
  /** Resolved dorkHome path (for the usage-data id, `lib/identity/telemetry-id`). */
  dorkHome: string;
  /** Current DorkOS version, stamped into every event's envelope. */
  dorkosVersion: string;
  /** Override the flush interval (tests). Defaults to {@link USAGE_FLUSH_INTERVAL_MS}. */
  flushIntervalMs?: number;
  /** Where batches go (tests). Defaults to {@link deliverTelemetry}. */
  deliver?: DeliverTelemetry;
  /** Clock override for the daily allowances (tests). */
  now?: () => Date;
}

/** Live reporter state; `null` when not registered or consent is off. */
interface ReporterState {
  dorkHome: string;
  dorkosVersion: string;
  deliver: DeliverTelemetry;
  queue: QueuedEvent[];
  timer: NodeJS.Timeout | null;
  /** Cached usage-data id, resolved lazily on a flush; cleared when it changes. */
  instanceId: string | null;
  /** Bumped on every usage-data id change, so a flush in flight drops its batch. */
  idGeneration: number;
  /** Stops listening for usage-data id changes. */
  stopIdListener: () => void;
  /** Guards against overlapping async flushes. */
  flushing: boolean;
  /** See {@link UsageReporterOptions.isConsentLive}. */
  isConsentLive: () => boolean;
  /** See {@link UsageReporterOptions.isAnalyticsLinkedToAccount}. */
  isAnalyticsLinkedToAccount: () => boolean;
  /** See {@link UsageReporterOptions.installGroupFacts}. */
  installGroupFacts: (() => InstallGroupSet) | null;
  /** Clock for the daily allowances and the daily `$groupidentify`. */
  now: () => Date;
  /** Today's allowance counts and drop tally (`./usage-allowances`). */
  dailyCaps: AllowanceState;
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
  // A re-register (or a disable) tears down any prior timer first, and logs
  // the drops it tallied; the counts themselves live on in the funnel record.
  if (state?.timer) clearTimeout(state.timer);
  state?.stopIdListener();
  if (state) logDroppedUsageEvents(state.dailyCaps, { endOfRun: true });
  if (!options.enabled) {
    state = null;
    return;
  }

  const now = options.now ?? (() => new Date());
  const s: ReporterState = {
    dorkHome: options.dorkHome,
    dorkosVersion: options.dorkosVersion,
    deliver: options.deliver ?? deliverTelemetry,
    queue: [],
    timer: null,
    instanceId: null,
    idGeneration: 0,
    // A new usage-data id (DOR-5010): nothing queued under the old one may
    // leave under either id, and the new group is identified fresh.
    stopIdListener: onTelemetryIdChange(() => {
      s.queue.length = 0;
      s.instanceId = null;
      s.idGeneration += 1;
      try {
        forgetGroupIdentified(funnelStatePath(s.dorkHome));
      } catch {
        // Telemetry must never fail user operations.
      }
    }),
    flushing: false,
    isConsentLive: options.isConsentLive,
    isAnalyticsLinkedToAccount: options.isAnalyticsLinkedToAccount ?? (() => false),
    installGroupFacts: options.installGroupFacts ?? null,
    now,
    dailyCaps: createAllowanceState(options.dorkHome, now),
  };
  state = s;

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

/**
 * Whether this batch may join a person: the account link and its opt-in hold
 * now, AND the id being sent is the one an account link carried (DOR-5723). A
 * computer linked while usage was off sent no id, so dorkos.ai never joined it;
 * its events stay anonymous until a fresh link sends the id. So do a computer's
 * events after the owner turned the account link back on in Settings, until
 * the next link. A reader that throws counts as not linked.
 *
 * @param s - The reporter's state.
 * @param distinctId - The usage-data id this batch goes out under.
 */
async function analyticsLinked(s: ReporterState, distinctId: string): Promise<boolean> {
  try {
    return (
      s.isAnalyticsLinkedToAccount() &&
      (await telemetryIdLinkedAs(s.dorkHome, distinctId)) &&
      !(await accountLinkHeldUntilNextLink(s.dorkHome))
    );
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
 * @returns Whether the event was queued. A caller that records "sent today"
 *   records it only then, so a dropped event is tried again later.
 */
export function reportUsageEvent(input: TelemetryEventInput): boolean {
  if (!state || !liveConsent(state)) return false;
  // Defensive: the registry is the source of truth even though the input is
  // typed. A malformed event is dropped, never sent.
  const parsed = TelemetryEventInputSchema.safeParse(input);
  if (!parsed.success) return false;
  if (!admitUsageEvent(state.dailyCaps, parsed.data.event)) return false;

  state.queue.push({ input: parsed.data, timestamp: new Date().toISOString() });
  // Bound the queue: drop the oldest overflow so a wedged endpoint can't grow
  // memory without limit.
  if (state.queue.length > USAGE_QUEUE_MAX) {
    state.queue.splice(0, state.queue.length - USAGE_QUEUE_MAX);
  }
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
  if (!s) return;
  logDroppedUsageEvents(s.dailyCaps, { endOfRun: false });
  if (s.flushing || s.queue.length === 0) return;
  // Consent withdrawn since these were queued: drop them, send nothing.
  if (!liveConsent(s)) {
    s.queue.length = 0;
    return;
  }
  s.flushing = true;
  const generation = s.idGeneration;
  try {
    const drained = s.queue.splice(0, USAGE_BATCH_MAX);

    // Resolve the usage-data id once and cache it until it changes.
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

    // Read at send time, so linking or unlinking mid-run takes effect on the
    // next flush. Anonymous unless the account link, its opt-in and the linked
    // id all hold; linked, each event names this install's group (DOR-5009).
    // The one gate for `$process_person_profile`, `$groups` and `$groupidentify`.
    const anonymous = !(await analyticsLinked(s, distinctId));
    if (s.idGeneration !== generation) return;
    const groupKey = anonymous ? null : distinctId;
    const events: Array<TelemetryEvent | InstallGroupIdentifyEvent> = [];
    for (const item of drained) {
      const candidate = {
        event: item.input.event,
        properties: sendTimeProperties(item.input, groupKey),
        distinctId,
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

    const identify = groupKey === null ? null : groupIdentifyIfDue(s, groupKey);
    if (identify) events.push(identify.event);

    if (s.idGeneration !== generation) return;
    // A forget waits for a send under way, and this waits for a forget that is asking.
    let sent = false;
    await sendUnderTelemetryId(distinctId, async () => {
      if (!liveConsent(s)) return;
      // Unlinked or opted out while it waited: a batch naming the account's group must not leave.
      if (groupKey !== null && !(await analyticsLinked(s, distinctId))) return;
      sent = true;
      await s.deliver('events', events);
    });
    // A change during the send cleared the memo for the new id; keep it clear.
    if (identify && sent && s.idGeneration === generation)
      markGroupIdentified(funnelStatePath(s.dorkHome), identify.facts, identify.at);
  } catch {
    // Telemetry must never fail user operations.
  } finally {
    if (state) state.flushing = false;
  }
}

/**
 * An event's properties as they leave. Anonymous (`groupKey` null):
 * `$process_person_profile: false`. Linked: `$groups` naming this install
 * (DOR-5009), and for `workspace_snapshot` also its own bucket values on the
 * person (DOR-5072), nothing else.
 */
function sendTimeProperties(input: TelemetryEventInput, groupKey: string | null) {
  if (groupKey === null) return { ...input.properties, $process_person_profile: false as const };
  const $groups = { install: groupKey };
  if (input.event === 'workspace_snapshot') {
    return { ...input.properties, $groups, $set: workspaceSnapshotPersonSet(input.properties) };
  }
  return { ...input.properties, $groups };
}

/**
 * The checked `$groupidentify` to send with this linked batch, with the facts
 * and time to record once it is handed on, or `null` when none is due or the
 * facts cannot be read. Never throws.
 */
function groupIdentifyIfDue(s: ReporterState, instanceId: string) {
  if (!s.installGroupFacts) return null;
  try {
    const facts = s.installGroupFacts();
    const at = s.now();
    const candidate = dueGroupIdentify({
      statePath: funnelStatePath(s.dorkHome),
      instanceId,
      facts,
      dorkosVersion: s.dorkosVersion,
      now: at,
    });
    const event = candidate && checkTelemetryPayload(GROUP_IDENTIFY_EVENT, candidate);
    return event ? { event, facts, at } : null;
  } catch {
    return null;
  }
}

/**
 * Stop the reporter and flush any remaining events. Called at graceful
 * shutdown so a clean exit doesn't drop the tail of the queue. Idempotent.
 */
export async function shutdownUsageReporter(): Promise<void> {
  if (!state) return;
  recordRunEnded(funnelStatePath(state.dorkHome));
  logDroppedUsageEvents(state.dailyCaps, { endOfRun: true });
  if (state.timer) {
    clearTimeout(state.timer);
    state.timer = null;
  }
  await flushUsageEvents();
  state?.stopIdListener();
  state = null;
}
