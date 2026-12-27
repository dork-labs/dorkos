/**
 * Anonymous daily heartbeat reporter (DOR-293; Tier 1 per ADR
 * 260713-143958, opt-in since ADR 260727-182651).
 *
 * Sends one small, anonymous JSON ping roughly once a day, through the
 * telemetry dispatcher (`services/telemetry/sink`), so the project can count
 * "known daily-active instances". It is a Tier 1 opt-in
 * channel: `config.telemetry.heartbeat` defaults to `false`, and the caller must
 * still fold in the notice-before-first-send gate (`hasTier1SendGate`) so a
 * never-answered install sends nothing until its first-run notice has been
 * shown. When `consent` is false — because the user has not turned it on, an env kill
 * switch is set, or the notice has not yet been shown — no network call, timer,
 * or disk read happens.
 *
 * What the payload contains is documented verbatim at
 * https://dorkos.ai/telemetry and in `docs/self-hosting/telemetry.mdx`. It
 * carries an anonymous per-install id, the version, OS/arch, which runtimes are
 * configured, whether the tunnel and cloud link are on, and rough counts —
 * never prompts, code, file paths, or session content. The anonymization bar
 * (no IP, no fingerprint, no content, no paths) is what every Tier 1
 * channel must meet.
 *
 * Consent lives in the shared `telemetry` consent namespace so the install
 * channel, error reporting, and future usage counters reuse it. See ADR
 * 260713-143958 and 260711-141639.
 *
 * @module services/telemetry/reporters/heartbeat-reporter
 */

import {
  bucketHeartbeatCounts,
  type HeartbeatCountValues,
} from '@dorkos/shared/heartbeat-telemetry';
import type { HeartbeatPayload } from '@dorkos/shared/telemetry-payloads';
import { checkTelemetryPayload, formatTelemetryDrop } from '@dorkos/shared/telemetry-registry';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  getOrCreateTelemetryId,
  sendUnderTelemetryId,
  telemetrySendsOpen,
} from '../../../lib/identity/telemetry-id.js';
import { logger } from '../../../lib/logger.js';
import { deliverTelemetry } from '../sink/telemetry-dispatch.js';
import type { DeliverTelemetry } from '../sink/telemetry-kinds.js';

/** Minimum gap between heartbeats: one day in milliseconds. */
export const HEARTBEAT_INTERVAL_MS = 24 * 60 * 60 * 1000;

/**
 * The most a daily check is pushed back past {@link HEARTBEAT_INTERVAL_MS}.
 * Each check waits a day plus a fresh draw between zero and this (full jitter,
 * capped), so servers started together drift apart instead of reporting
 * together; the on-disk marker still holds the send to once a day.
 */
export const HEARTBEAT_JITTER_MAX_MS = 60 * 60 * 1000;

/**
 * The wait before the next daily check: a day, plus full jitter up to
 * {@link HEARTBEAT_JITTER_MAX_MS}.
 *
 * @param random - A source of uniform numbers in `[0, 1)`; a value outside is clamped.
 * @returns The wait in whole milliseconds.
 */
export function heartbeatCheckDelay(random: () => number = Math.random): number {
  const draw = Math.min(1, Math.max(0, random()));
  return HEARTBEAT_INTERVAL_MS + Math.floor(draw * HEARTBEAT_JITTER_MAX_MS);
}

/** File (under dorkHome) recording when the last heartbeat was sent (epoch ms as text). */
export const LAST_SENT_FILENAME = 'heartbeat-last-sent';

/** Inputs needed to build a {@link HeartbeatPayload}, minus the derived OS string. */
export interface HeartbeatInput {
  instanceId: string;
  dorkosVersion: string;
  runtimesConfigured: string[];
  tunnelEnabled: boolean;
  cloudLinked: boolean;
  counts: HeartbeatCountValues;
}

/**
 * Build the anonymous heartbeat payload. Pure except for reading
 * `process.platform`/`process.arch` for the `os` field — no PII is ever
 * introduced here.
 *
 * @param input - The anonymous facts to include.
 */
export function buildHeartbeatPayload(input: HeartbeatInput): HeartbeatPayload {
  return {
    instanceId: input.instanceId,
    dorkosVersion: input.dorkosVersion,
    os: `${process.platform}-${process.arch}`,
    runtimesConfigured: input.runtimesConfigured,
    tunnelEnabled: input.tunnelEnabled,
    cloudLinked: input.cloudLinked,
    counts: bucketHeartbeatCounts(input.counts),
  };
}

/**
 * Whether a heartbeat is due given the last-sent time and the current time.
 * Due when it has never been sent (`null`) or at least a day has elapsed.
 *
 * @param lastSentMs - Epoch ms of the previous send, or `null` if never sent.
 * @param nowMs - Current epoch ms.
 */
export function isHeartbeatDue(lastSentMs: number | null, nowMs: number): boolean {
  if (lastSentMs === null) return true;
  return nowMs - lastSentMs >= HEARTBEAT_INTERVAL_MS;
}

/**
 * Hand a heartbeat payload to the dispatcher, which checks it again and sends
 * it, or prints it in debug mode. A payload that fails the telemetry
 * registry's check is dropped and counted, never sent; in debug mode the
 * failing field paths (never values) are printed (DOR-5001). Never throws.
 *
 * @param payload - The anonymous payload to send.
 * @param debug - When true, print the failing field paths of a dropped payload.
 * @param deliver - Where it goes; the dispatcher by default.
 */
export async function sendHeartbeat(
  payload: HeartbeatPayload,
  debug = false,
  deliver: DeliverTelemetry = deliverTelemetry
): Promise<void> {
  const printDrop = (paths: string[]): void => {
    process.stderr.write(
      `[Telemetry] DORKOS_TELEMETRY_DEBUG: ${formatTelemetryDrop('heartbeat_sent', paths)}\n`
    );
  };
  const checked = checkTelemetryPayload('heartbeat_sent', payload, debug ? printDrop : undefined);
  if (!checked) return;
  try {
    // A forget waits for a send under way, and this waits for a forget that is asking.
    await sendUnderTelemetryId(payload.instanceId, () => deliver('heartbeat', [checked]));
  } catch {
    // Telemetry must never fail user operations.
  }
}

/** Read the last-sent epoch ms from disk, or `null` if absent/unreadable. */
async function readLastSent(dorkHome: string): Promise<number | null> {
  try {
    const raw = await fs.readFile(path.join(dorkHome, LAST_SENT_FILENAME), 'utf8');
    const parsed = Number.parseInt(raw.trim(), 10);
    return Number.isFinite(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** Persist the last-sent epoch ms to disk. Best-effort; errors are swallowed. */
async function writeLastSent(dorkHome: string, nowMs: number): Promise<void> {
  try {
    await fs.mkdir(dorkHome, { recursive: true });
    await fs.writeFile(path.join(dorkHome, LAST_SENT_FILENAME), String(nowMs), 'utf8');
  } catch {
    // Best-effort — a failed write just means we may send again sooner.
  }
}

/** Options for {@link maybeSendHeartbeat} and {@link registerHeartbeat}. */
export interface HeartbeatOptions {
  /**
   * The final send decision for the heartbeat. Must already fold in the channel
   * flag, the env kill switch (`DO_NOT_TRACK` / `DORKOS_TELEMETRY_DISABLED`) via
   * `resolveTelemetryConsent`, AND the Tier 1 notice-before-first-send gate
   * (`hasTier1SendGate`) at the call site — this module treats it as the final
   * word.
   */
  consent: boolean;
  /**
   * Live consent, read right before each send: the `telemetry.heartbeat`
   * setting through the env kill switch, as it is NOW. `consent` is only the
   * boot-time snapshot, so without this a person turning the heartbeat off
   * mid-run would keep sending until the next restart (DOR-4406). A reader that
   * throws counts as no. Required, so no caller can leave it out.
   */
  isConsentLive: () => boolean;
  /**
   * Debug mode (`DORKOS_TELEMETRY_DEBUG`): build the payload on every start
   * (the dispatcher prints it instead of sending it), and do not persist the
   * last-sent marker so it can be re-inspected on every start.
   */
  debug: boolean;
  /** Where the heartbeat goes (tests). Defaults to the dispatcher. */
  deliver?: DeliverTelemetry;
  /** Resolved dorkHome path (for the instance id and last-sent marker). */
  dorkHome: string;
  /** Current DorkOS version. */
  dorkosVersion: string;
  /** Enabled runtime ids. */
  runtimesConfigured: string[];
  /** Whether the tunnel is enabled. */
  tunnelEnabled: boolean;
  /** Whether this instance is cloud-linked. */
  cloudLinked: boolean;
  /** Lazily gather activity counts at send time. Best-effort; may throw (guarded). */
  collectCounts: () => HeartbeatCountValues | Promise<HeartbeatCountValues>;
}

/** Read live consent; a reader that throws counts as no. */
function liveConsent(options: HeartbeatOptions): boolean {
  try {
    return options.isConsentLive();
  } catch {
    return false;
  }
}

/**
 * Send a heartbeat if consent is on and one is due. No-op (zero disk, zero
 * network) when `consent` is false or live consent says no now. Returns
 * whether one was due and built: true also when debug mode printed it instead,
 * or the telemetry registry check dropped it (that day still counts as sent,
 * so it is not retried until the next day).
 *
 * @param options - Consent, identity, and count-collection inputs.
 */
export async function maybeSendHeartbeat(options: HeartbeatOptions): Promise<boolean> {
  if (!options.consent || !liveConsent(options)) return false;

  const now = Date.now();
  const lastSent = await readLastSent(options.dorkHome);
  // Debug mode always builds and prints the payload so it can be audited every
  // start; a real send still honors the once-a-day cadence.
  if (!options.debug && !isHeartbeatDue(lastSent, now)) return false;

  let counts: HeartbeatCountValues = { agents: 0, tasks: 0, relayAdapters: 0 };
  try {
    counts = await options.collectCounts();
  } catch {
    // Counts are best-effort; a failure just sends zeros.
  }

  await telemetrySendsOpen();
  // Read again right before the send: counts can take a moment, and a person
  // may have said no in between.
  if (!liveConsent(options)) return false;
  const instanceId = await getOrCreateTelemetryId(options.dorkHome);
  const payload = buildHeartbeatPayload({
    instanceId,
    dorkosVersion: options.dorkosVersion,
    runtimesConfigured: options.runtimesConfigured,
    tunnelEnabled: options.tunnelEnabled,
    cloudLinked: options.cloudLinked,
    counts,
  });

  await sendHeartbeat(payload, options.debug, options.deliver);
  // Don't advance the cadence marker in debug mode — the payload was printed,
  // not sent, so a real send is still due.
  if (!options.debug) {
    await writeLastSent(options.dorkHome, now);
  }
  return true;
}

/**
 * Register the daily heartbeat for the lifetime of the server.
 *
 * No-op when `options.consent` is false — no timer is scheduled and nothing is
 * read or sent. `consent` must already fold in the channel flag, the env kill
 * switches, and the Tier 1 notice-before-first-send gate at the call site. When
 * consent is on, it sends immediately if one is due (the once-a-day cadence is
 * enforced by the on-disk marker, so a restart storm cannot spam the endpoint)
 * and then re-checks daily, each wait jittered ({@link heartbeatCheckDelay}).
 * The timer is `unref()`ed so it never keeps the process alive.
 *
 * @param options - Consent, identity, and count-collection inputs.
 */
export function registerHeartbeat(options: HeartbeatOptions): void {
  if (!options.consent) return;

  void maybeSendHeartbeat(options).catch(() => {
    // Swallowed — never let telemetry crash startup.
  });

  const arm = () => {
    setTimeout(() => {
      void maybeSendHeartbeat(options)
        .catch(() => {})
        .finally(arm);
    }, heartbeatCheckDelay()).unref();
  };
  arm();

  logger.info('[Telemetry] Daily heartbeat registered');
}
