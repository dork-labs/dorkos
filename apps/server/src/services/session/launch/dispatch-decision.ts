/**
 * The dispatch handshake's waiting half (spec `warm-process-lifecycle` D2,
 * DOR-2065): start a runtime's stream and learn, before any turn is shown,
 * whether it may start or must stay queued behind the agent's background work.
 *
 * @module services/session/launch/dispatch-decision
 */
import type { DispatchHoldHandshake } from '@dorkos/shared/agent-runtime';
import type { QueuedWaitingOn, StreamEvent } from '@dorkos/shared/types';

/**
 * How long a runtime may take to answer the dispatch handshake before the turn
 * starts anyway. Far past the settle interval and a launch resolution; reached
 * only if a runtime forgets to answer, and then the turn simply starts late.
 */
export const DISPATCH_DECISION_TIMEOUT_MS = 30_000;

/** Checks scoped to a single invocation of the runtime. */
export interface DispatchSendChecks {
  /** Read last before the runtime call. A Stop during startup prevents the send (DOR-5562). */
  stopAsked?: () => boolean;
  /** That same invocation accepted a hold and returned without yielding or throwing. */
  onEmptyHold?: () => void;
}

/**
 * Start a runtime's stream and wait for its answer to the dispatch handshake
 * before anything is shown (spec `warm-process-lifecycle` D2, DOR-2065).
 *
 * The runtime answers `proceed()` or `hold(waitingOn)` before its stream yields
 * anything. The first event, an end or a throw also count as "go ahead", so a
 * runtime that never answers costs nothing but the timeout; a `hold` that
 * arrives after that answers `false`, and the runtime goes on with the turn. On `go`, the
 * returned stream replays the event already pulled and continues the same
 * generator; a throw surfaces from it exactly as from the runtime's own stream.
 *
 * @param start - Calls the runtime with the handshake
 * @param timeoutMs - Bound on waiting for an answer
 * @param onEmptyHold - Release a first-send claim only on a confirmed empty hold
 */
export async function awaitDispatchDecision(
  start: (hold: DispatchHoldHandshake) => AsyncGenerator<StreamEvent>,
  timeoutMs = DISPATCH_DECISION_TIMEOUT_MS,
  onEmptyHold?: () => void
): Promise<{ held: QueuedWaitingOn } | { stream: AsyncIterable<StreamEvent> }> {
  let held: QueuedWaitingOn | undefined;
  // Once the turn is under way — the runtime proceeded, yielded, ended, or the
  // timeout gave up waiting — a hold can no longer be honoured: there is no
  // queue row to put back, so the runtime is told to go on instead.
  let settled = false;
  let proceeded = false;
  let decide!: () => void;
  const decided = new Promise<void>((resolve) => {
    decide = () => {
      settled = true;
      resolve();
    };
  });
  const generator = start({
    proceed: () => {
      proceeded = true;
      decide();
    },
    hold: (waitingOn) => {
      if (settled) return false;
      held = waitingOn;
      decide();
      return true;
    },
  });
  const first = generator.next();
  // A throw is the turn's to report, through the stream below.
  const firstSettled = first.then(
    (result) => result.done === true,
    () => false
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    decided,
    firstSettled,
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, timeoutMs);
      timer.unref?.();
    }),
  ]);
  clearTimeout(timer);
  settled = true;
  if (held !== undefined) {
    // The runtime ends its stream after holding; let it finish.
    if ((await firstSettled) && !proceeded) onEmptyHold?.();
    return { held };
  }
  return {
    stream: (async function* () {
      const result = await first;
      if (result.done) return;
      yield result.value;
      yield* generator;
    })(),
  };
}
