/**
 * The dispatch handshake's waiting half (spec `warm-process-lifecycle` D2,
 * DOR-2065): start a runtime's stream and learn, before any turn is shown,
 * whether it may start or must stay queued behind the agent's background work.
 *
 * And the start gate after it (spec `space-computer-contract` §5.2, D20):
 * between a turn's `turn_start` and its first read of the runtime's stream, the
 * runtime gets no words until the start was recorded, and a turn that could
 * not record it ends with a plain error instead.
 *
 * @module services/session/launch/dispatch-decision
 */
import type { DispatchHoldHandshake } from '@dorkos/shared/agent-runtime';
import type { QueuedWaitingOn, StreamEvent } from '@dorkos/shared/types';
import { logError, logger } from '../../../lib/logger.js';
import type { StartWatch } from '../message-dispatcher/state.js';
import { turnNotStarted } from './turn-not-started.js';

/**
 * How long a runtime may take to answer the dispatch handshake before the turn
 * starts anyway. Far past the settle interval and a launch resolution; reached
 * only if a runtime forgets to answer, and then the turn simply starts late.
 */
export const DISPATCH_DECISION_TIMEOUT_MS = 30_000;

/** Ends a runtime's wait on {@link DispatchHoldHandshake.proceed}: its turn was dropped, unread. */
class TurnDroppedError extends Error {
  constructor() {
    super('This turn was dropped before it started');
    this.name = 'TurnDroppedError';
  }
}

/** Checks scoped to a single invocation of the runtime. */
export interface DispatchSendChecks {
  /** Read last before the runtime call. A Stop during startup prevents the send (DOR-5562). */
  stopAsked?: () => boolean;
  /** A Stop pressed in this chat before the words go out: the turn is shown, and ends stopped. */
  startWatch?: Pick<StartWatch, 'stopped' | 'lastAsk'>;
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
 * Closed before it was ever read, it ends the runtime's stream too: `proceed()`'s
 * promise rejects, so a runtime waiting on it stops without sending the words. The
 * close resolves once that runtime is done, so the chat's next turn never meets a
 * process this one was still replacing.
 *
 * @param start - Calls the runtime with the handshake
 * @param timeoutMs - Bound on waiting for an answer
 * @param onEmptyHold - Release a first-send claim only on a confirmed empty hold
 * @param stopAsked - Asked once the runtime waits to send: a turn stopped by then sends nothing
 * @param lastAsk - What the runtime asks last, just before the words go out
 */
export async function awaitDispatchDecision(
  start: (hold: DispatchHoldHandshake) => AsyncGenerator<StreamEvent>,
  timeoutMs = DISPATCH_DECISION_TIMEOUT_MS,
  onEmptyHold?: () => void,
  stopAsked?: () => boolean,
  lastAsk?: () => boolean
): Promise<{ held: QueuedWaitingOn } | { stopped: true } | { stream: AsyncIterable<StreamEvent> }> {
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
  // Resolves once the caller reads the stream, which it does only after it
  // showed the turn and reported it started.
  let read!: () => void;
  let drop!: (reason: Error) => void;
  const reading = new Promise<void>((resolve, reject) => {
    read = resolve;
    drop = reject;
  });
  // A runtime that never waits on it leaves nobody to hear the rejection.
  reading.catch(() => undefined);
  const generator = start({
    proceed: () => {
      proceeded = true;
      decide();
      return reading;
    },
    ...(lastAsk ? { stopAsked: lastAsk } : {}),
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
  await settledWithin(Promise.race([decided, firstSettled]), timeoutMs);
  settled = true;
  if (held !== undefined) {
    // The runtime ends its stream after holding; let it finish.
    if ((await firstSettled) && !proceeded) onEmptyHold?.();
    return { held };
  }
  const events = (async function* () {
    const result = await first;
    if (result.done) return;
    yield result.value;
    yield* generator;
  })();
  let opened = false;
  const iterator: AsyncIterator<StreamEvent> = {
    next: () => {
      opened = true;
      read();
      return events.next();
    },
    return: async () => {
      if (opened) return events.return(undefined);
      opened = true;
      drop(new TurnDroppedError());
      // Not awaited: it waits behind the first event of a runtime that never answered.
      void generator.return(undefined).catch(() => undefined);
      // One that did answer may still be closing its old process, so its end is waited for.
      if (proceeded) await settledWithin(firstSettled, timeoutMs);
      return events.return(undefined);
    },
  };
  // Stopped while the runtime got ready. Only one that waits on `proceed()` surely sent nothing.
  if (proceeded && stopAsked?.() === true) {
    await iterator.return!();
    return { stopped: true };
  }
  return { stream: { [Symbol.asyncIterator]: () => iterator } };
}

/** Wait for `work`, which never rejects, but no longer than `ms`. */
async function settledWithin(work: Promise<unknown>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const bound = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
  await Promise.race([work, bound]);
  clearTimeout(timer);
}

/** What the person in the chat reads when a turn could not start. */
const NOT_SENT = 'This didn’t reach your agent. Try again.';
/** The same, when the disk is why. */
const NOT_SENT_DISK_FULL =
  'This didn’t reach your agent. Try again, and check this computer’s free disk space.';

/** Whether a write failed because the disk is full, however deep the cause sits. */
function isDiskFull(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const { code } = err as { code?: unknown };
  return (
    code === 'SQLITE_FULL' ||
    code === 'ENOSPC' ||
    /database or disk is full/i.test(err.message) ||
    isDiskFull(err.cause)
  );
}

/** One turn's stream, held to its start. */
export interface StartGate {
  /** The runtime's events, or the refusal when the start failed. */
  readonly stream: AsyncIterable<StreamEvent>;
  /** Record the start. Never throws. @param seq - The `turn_start`'s seq. */
  onTurnStart(seq: number): void;
  /**
   * The turn could not even be opened in the chat, so nothing was read.
   *
   * @param err - Why.
   * @returns True once: {@link stream} is now the refusal, so open the turn again to show it.
   */
  openingFailed(err: unknown): boolean;
  /** End the runtime's stream, read or not. Safe to call after the turn ended. */
  close(): void;
}

/**
 * Hold a runtime's stream to its turn's start.
 *
 * @param source - The runtime's stream, not read yet.
 * @param sessionId - The chat.
 * @param onTurnStart - Records the start; a throw keeps the words from the runtime.
 */
export function startGate(
  source: AsyncIterable<StreamEvent>,
  sessionId: string,
  onTurnStart: ((seq: number) => void) | undefined
): StartGate {
  const events = source[Symbol.asyncIterator]();
  let failure: string | undefined;
  let shown = NOT_SENT;
  let opened = false;
  const refuse = (err: unknown): void => {
    failure = err instanceof Error ? err.message : String(err);
    if (isDiskFull(err)) shown = NOT_SENT_DISK_FULL;
    logger.error('[start-gate] a turn’s start was not recorded; it does not run', {
      sessionId,
      ...logError(err),
    });
  };
  const close = async (): Promise<void> => {
    try {
      await events.return?.();
    } catch {
      // The turn is over either way.
    }
  };
  async function* gated(): AsyncGenerator<StreamEvent> {
    if (failure === undefined) {
      yield* { [Symbol.asyncIterator]: () => events };
      return;
    }
    // Waited for: the chat's next turn may start as soon as this one ends.
    await close();
    yield* turnNotStarted(sessionId, 'start-not-recorded', shown, failure);
  }
  return {
    stream: gated(),
    onTurnStart: (seq) => {
      opened = true;
      if (failure !== undefined) return;
      try {
        onTurnStart?.(seq);
      } catch (err) {
        refuse(err);
      }
    },
    openingFailed: (err) => {
      if (opened || failure !== undefined) return false;
      refuse(err);
      return true;
    },
    close: () => void close(),
  };
}
