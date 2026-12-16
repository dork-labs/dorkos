/**
 * The owner's Test button for one destination they added (DOR-5000).
 *
 * It sends one synthetic `telemetry_destination_test` event, the envelope and
 * no properties, to that destination only, through the same registry check
 * and the same encoder real data goes through. What comes back says whether
 * it arrived, never what the destination answered:
 *
 * - `ok`, the HTTP `status` and how long it took;
 * - or why not: a status outside 2xx, a redirect (never followed), no answer
 *   within 5 seconds, a network failure, an address the rules refuse, or a
 *   secret that cannot be read.
 *
 * The answer's body and headers are never read into the result, so a
 * destination cannot echo anything back through DorkOS. The doors refuse a
 * test under the kill switch, and limit tests to one per destination every 5
 * seconds and ten a minute in all ({@link DestinationTestLimiter}).
 *
 * @module services/telemetry/sink/destination-test
 */
import {
  checkTelemetryPayload,
  TELEMETRY_DESTINATION_TEST_EVENT,
} from '@dorkos/shared/telemetry-registry';
import type { TelemetryDestinationTestResult } from '@dorkos/shared/telemetry-destinations';

import { checkDestinationAddress } from './destination-address.js';
import { addressOf, type TelemetryDestinationStore } from './destination-store.js';
import { encodeForDestination } from './telemetry-dispatch.js';

/**
 * How long a test may wait for an answer.
 *
 * @internal Exported for testing.
 */
export const DESTINATION_TEST_TIMEOUT_MS = 5_000;

/** The shortest gap between two tests of one destination. */
const DESTINATION_TEST_GAP_MS = 5_000;

/** The most tests in any minute, every destination together. */
const DESTINATION_TESTS_PER_MINUTE = 10;

/** What a test reads besides the destination. */
export interface DestinationTestDeps {
  /** The owner's destinations. */
  readonly store: TelemetryDestinationStore;
  /** This install's anonymous id, the envelope's `distinctId`. */
  readonly instanceId: () => Promise<string>;
  /** The running DorkOS version. */
  readonly dorkosVersion: string;
  /** Whether this server is a hub. */
  readonly hub: () => boolean;
  /** `fetch`; the global by default. */
  readonly fetchImpl?: typeof fetch;
  /** The clock. */
  readonly now?: () => Date;
  /** The wait for an answer. Defaults to {@link DESTINATION_TEST_TIMEOUT_MS}. */
  readonly timeoutMs?: number;
}

/** Holds the test rate: one per destination per gap, and a ceiling per minute. */
export class DestinationTestLimiter {
  private readonly lastByDestination = new Map<string, number>();
  private recent: number[] = [];

  /**
   * Whether a test of `id` may run now, counting it when it may.
   *
   * @param id - The destination.
   * @param nowMs - The time, in milliseconds.
   */
  allow(id: string, nowMs: number): boolean {
    this.recent = this.recent.filter((at) => nowMs - at < 60_000);
    const last = this.lastByDestination.get(id);
    if (last !== undefined && nowMs - last < DESTINATION_TEST_GAP_MS) return false;
    if (this.recent.length >= DESTINATION_TESTS_PER_MINUTE) return false;
    this.lastByDestination.set(id, nowMs);
    this.recent.push(nowMs);
    return true;
  }
}

/**
 * Send the test event to one stored destination.
 *
 * @param deps - The store, identity and edges.
 * @param id - The destination; the caller has checked it exists.
 */
export async function sendDestinationTest(
  deps: DestinationTestDeps,
  id: string
): Promise<TelemetryDestinationTestResult> {
  const now = (deps.now ?? (() => new Date()))();
  const started = Date.now();
  const elapsed = () => Math.max(0, Date.now() - started);
  const stored = deps.store.get(id);
  if (!stored) return { ok: false, latencyMs: 0, reason: 'address' };
  const verdict = checkDestinationAddress(addressOf(stored), {
    pathAllowed: stored.format !== 'posthog',
    hub: deps.hub(),
  });
  if (!verdict.ok) return { ok: false, latencyMs: 0, reason: 'address' };
  const destination = await deps.store.resolve(stored);
  if (!destination) return { ok: false, latencyMs: 0, reason: 'secret' };

  const event = checkTelemetryPayload(TELEMETRY_DESTINATION_TEST_EVENT, {
    event: TELEMETRY_DESTINATION_TEST_EVENT,
    properties: {},
    distinctId: await deps.instanceId(),
    timestamp: now.toISOString(),
    dorkosVersion: deps.dorkosVersion,
  });
  if (!event) return { ok: false, latencyMs: 0, reason: 'network' };
  const [request] = encodeForDestination(
    destination,
    'events',
    [{ name: TELEMETRY_DESTINATION_TEST_EVENT, payload: event }],
    now
  );
  if (!request) return { ok: false, latencyMs: 0, reason: 'network' };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? DESTINATION_TEST_TIMEOUT_MS);
  timer.unref?.();
  try {
    const response = await (deps.fetchImpl ?? fetch)(request.url, {
      method: 'POST',
      headers: request.headers,
      body: request.body,
      redirect: 'manual',
      signal: controller.signal,
    });
    // Never read: nothing the destination says comes back through DorkOS.
    void response.body?.cancel().catch(() => undefined);
    const latencyMs = elapsed();
    if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
      return { ok: false, status: response.status, latencyMs, reason: 'redirect' };
    }
    if (response.status < 200 || response.status >= 300) {
      return { ok: false, status: response.status, latencyMs, reason: 'http-status' };
    }
    return { ok: true, status: response.status, latencyMs };
  } catch {
    return {
      ok: false,
      latencyMs: elapsed(),
      reason: controller.signal.aborted ? 'timeout' : 'network',
    };
  } finally {
    clearTimeout(timer);
  }
}
