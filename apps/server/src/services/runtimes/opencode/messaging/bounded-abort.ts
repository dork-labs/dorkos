/**
 * Bounded waits for an OpenCode sidecar that may never answer.
 *
 * Mirrors the load-bearing details of claude-code's `sessions/bounded-control.ts`
 * (DOR-1244) for the same reason: a promise that only a backend ack settles must
 * not be trusted to settle at all. A wedged sidecar drops the request rather
 * than refusing it, so an unbounded await hangs the caller for ever.
 *
 * Lifted off `opencode-runtime.ts` so that file stays under the repo's 500-line
 * ceiling. Callers own the turn, select its client and decide when to stop.
 *
 * @module services/runtimes/opencode/bounded-abort
 */
import type { OpencodeClient } from '@opencode-ai/sdk';
import { unwrap } from '../sessions/sdk-result.js';
import type { InterruptReceipt } from '@dorkos/shared/types';
import { logger } from '../../../../lib/logger.js';
import { INTERRUPT_ACK_TIMEOUT_MS } from '../runtime-constants.js';

/** Sleep helper for the stream-liveness race. */
export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Outcome of a bounded permission or abort request. */
type SidecarAck =
  /** The backend answered, and the answer is `request`'s return value. */
  | { kind: 'settled'; confirmed: boolean }
  /** The backend answered with a rejection — a refusal, not silence. */
  | { kind: 'refused' }
  /** Nothing answered inside the bound — which says nothing about whether it ever will. */
  | { kind: 'unacked' };

/**
 * Race one sidecar request against {@link INTERRUPT_ACK_TIMEOUT_MS},
 * mirroring the load-bearing details of claude-code's `awaitStopAck`
 * (`sessions/bounded-control.ts`, DOR-1244) for the same reason: a promise
 * that only a backend ack settles must not be trusted to settle at all.
 *
 * Never throws, whichever way the race goes and however `request` fails —
 * `request` is INVOKED here rather than passed in as an already-started
 * promise, so a SYNCHRONOUS throw from it becomes a `refused` like any other
 * failure instead of escaping past the bound this function exists to
 * provide — and never leaves a live timer behind.
 *
 * @param request - Report whether the sidecar confirmed the request.
 * @returns The tri-state outcome; the caller decides what each means for its
 *   own `false` vs `true`.
 */
export function awaitSidecarAck(
  request: (signal: AbortSignal) => Promise<boolean>
): Promise<SidecarAck> {
  const deadline = new AbortController();
  const settled: Promise<SidecarAck> = (async () => request(deadline.signal))().then(
    (confirmed) => ({ kind: 'settled', confirmed }) as const,
    () => ({ kind: 'refused' }) as const
  );
  let timer: NodeJS.Timeout | undefined;
  return (async () => {
    try {
      const expiry = new Promise<SidecarAck>((resolve) => {
        timer = setTimeout(() => {
          resolve({ kind: 'unacked' });
          deadline.abort();
        }, INTERRUPT_ACK_TIMEOUT_MS);
        timer.unref?.();
      });
      return await Promise.race([settled, expiry]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  })();
}

/** Ask the original sidecar to stop the native session that owns the turn. */
export async function abortNativeSession(
  client: OpencodeClient,
  id: string,
  signal?: AbortSignal
): Promise<boolean> {
  const result = await client.session.abort({ path: { id }, ...(signal ? { signal } : {}) });
  return unwrap(result, 'session.abort') === true;
}

/** Stop a single native session and distinguish a confirmed stop from lost delivery. */
export async function stopOpenCodeSession(
  sessionId: string,
  runtime: string,
  request: (signal: AbortSignal) => Promise<boolean>
): Promise<InterruptReceipt> {
  const ack = await awaitSidecarAck(request);
  // The tri-state is worth telling apart in the log: REFUSED means the
  // sidecar answered and said no (a bug or a race, not a wedge); UNACKED
  // means the bound itself fired, which is the wedge this whole path
  // exists for.
  switch (ack.kind) {
    case 'settled':
      if (ack.confirmed) {
        logger.debug('[OpenCodeRuntime] interrupted in-flight turn', { sessionId });
        return { outcome: 'acked', runtime };
      }
      logger.warn('[OpenCodeRuntime] interrupt returned false', { sessionId });
      return { outcome: 'unconfirmed', reason: 'runtime-declined', runtime };
    case 'refused':
      // The call itself blew up — the sidecar is down, or the network is. The
      // turn is untouched and nothing DorkOS did ended it, which is `failed`
      // rather than `unconfirmed`: this one reads as an error and asks the
      // person to try again.
      logger.warn('[OpenCodeRuntime] interrupt call failed', { sessionId });
      return { outcome: 'failed', reason: 'delivery-failed', runtime };
    case 'unacked':
      logger.warn('[OpenCodeRuntime] interrupt timed out waiting for an ack', { sessionId });
      return { outcome: 'unconfirmed', reason: 'ack-timeout', runtime };
  }
}
