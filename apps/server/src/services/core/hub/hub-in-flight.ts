/**
 * The requests a hub admitted and has not finished answering. Signing
 * everyone out (`hub-sessions-end.ts`) first stops serving, so nothing new is
 * admitted, then waits for these to finish ({@link drainHubRequests}): a
 * sign-in or an API key a request was still making is then already in the
 * store when every session and key is deleted, rather than written after.
 *
 * Counted where the front door hands an admitted request to the app
 * (`http/front-door.ts`), and done when the app's answer is finished, not
 * when its socket closes: a handler can still be writing after the hub drops
 * the connection. Only on a hub; elsewhere nothing is counted.
 *
 * @module services/core/hub/hub-in-flight
 */
import { currentServerRole } from '../../../lib/server-role.js';

/** How long signing everyone out waits for requests in flight. */
export const HUB_DRAIN_TIMEOUT_MS = 30_000;

/** Requests admitted and not yet answered. */
let inFlight = 0;

/** Who waits for the count to reach zero. */
const waiting = new Set<() => void>();

/**
 * Count one admitted request until the returned function is called, once,
 * when its answer is finished.
 *
 * @returns Call when the request is done; later calls do nothing.
 */
export function noteHubRequest(): () => void {
  if (currentServerRole() !== 'hub') return () => undefined;
  inFlight += 1;
  let done = false;
  return () => {
    if (done) return;
    done = true;
    inFlight -= 1;
    if (inFlight === 0) for (const wake of [...waiting]) wake();
  };
}

/**
 * Wait until no admitted request is in flight, at most `timeoutMs`.
 *
 * @param timeoutMs - The longest wait.
 * @returns Whether every request finished in time.
 */
export function drainHubRequests(timeoutMs: number = HUB_DRAIN_TIMEOUT_MS): Promise<boolean> {
  if (inFlight === 0) return Promise.resolve(true);
  return new Promise((resolve) => {
    const wake = () => {
      clearTimeout(timer);
      waiting.delete(wake);
      resolve(true);
    };
    const timer = setTimeout(() => {
      waiting.delete(wake);
      resolve(false);
    }, timeoutMs);
    timer.unref();
    waiting.add(wake);
  });
}

/** How many admitted requests are in flight now. */
export function hubRequestsInFlight(): number {
  return inFlight;
}
