/**
 * The events of one run's turn, for whoever watches that run (spec
 * `turns-survive-restarts` §3.1 `watch`, whose wire form is `session.stream`).
 *
 * The dispatcher tells this registry every event the runtime sends in a turn
 * the turn port started (`withRunTurn` in `message-dispatcher/turn-deps.ts`);
 * the space face hands a watcher the run's events
 * from here. A caller that reads what its turn said (a scheduled task's
 * summary, its refused asks) watches here instead of driving the runtime
 * itself. In-process on a Mac; nothing is kept, so a watcher hears only what
 * happens after it starts watching.
 *
 * @module services/session/turn-port/run-events
 */
import type { InterruptReceipt, StreamEvent } from '@dorkos/shared/types';
import type { SessionEvent } from '@dorkos/shared/session-stream';
import { logger } from '../../../lib/logger.js';

/** How to stop each run's turn while its runtime is sending, and which chat it runs in, by run id. */
const stoppers = new Map<
  string,
  { stop: () => Promise<InterruptReceipt>; chatOf?: () => string }
>();

/**
 * Hold how to stop a run's turn while its runtime sends it (`withRunTurn`).
 *
 * @param runId - The run.
 * @param stop - Interrupts the run's turn at its runtime.
 * @param chatOf - The id the runtime names the turn's chat by now, for an answer to its ask.
 * @returns A function that lets it go, once the turn's events have ended.
 */
export function holdRunStopper(
  runId: string,
  stop: () => Promise<InterruptReceipt>,
  chatOf?: () => string
): () => void {
  const held = { stop, ...(chatOf ? { chatOf } : {}) };
  stoppers.set(runId, held);
  return () => {
    if (stoppers.get(runId) === held) stoppers.delete(runId);
  };
}

/**
 * Stop a run's own turn at its runtime (§3.1 `stop`), leaving its chat's queue
 * and every other turn alone.
 *
 * @param runId - The run.
 * @returns The runtime's receipt, or `undefined` when the run has no turn running here.
 */
export function stopRunTurn(runId: string): Promise<InterruptReceipt> | undefined {
  return stoppers.get(runId)?.stop();
}

/**
 * The chat a run's turn runs in here, by the id its runtime names it now
 * (§3.1 `answer`).
 *
 * @param runId - The run.
 * @returns The chat's id, or `undefined` when the run has no turn running here.
 */
export function runTurnChatOf(runId: string): string | undefined {
  return stoppers.get(runId)?.chatOf?.();
}

/** Who hears what, by run id. */
const watchers = new Map<string, Set<(event: StreamEvent) => void>>();

/**
 * Hear every event of a run's turn from now on.
 *
 * @param runId - The run.
 * @param hear - Called with each event. A throw is logged and never reaches the turn.
 * @returns A function that stops listening.
 */
export function watchRunEvents(runId: string, hear: (event: StreamEvent) => void): () => void {
  let heard = watchers.get(runId);
  if (!heard) {
    heard = new Set();
    watchers.set(runId, heard);
  }
  heard.add(hear);
  return () => {
    const left = watchers.get(runId);
    left?.delete(hear);
    if (left?.size === 0) watchers.delete(runId);
  };
}

/**
 * What the dispatcher calls with each event of a run's turn.
 *
 * @param runId - The run whose turn it is.
 * @returns A teller that hands one event to the run's watchers.
 */
export function runEventTeller(runId: string): (event: StreamEvent) => void {
  return (event) => {
    const heard = watchers.get(runId);
    if (!heard) return;
    for (const hear of [...heard]) {
      try {
        hear(event);
      } catch (err) {
        logger.warn('[turn-port] a run event watcher threw', {
          runId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  };
}

/** A room turn's chat-event watchers, by run id (T10): who hears, and who hears the end. */
const sessionWatchers = new Map<
  string,
  Set<{ hear: (event: SessionEvent) => void; ended: (err?: Error) => void }>
>();

/** Each forwarded run's stop, and its chat's own answer to "is it parked on a person", by run id. */
const forwarders = new Map<string, { stop: () => void; waitsOnPerson: () => boolean }>();

/**
 * Whether a room turn's run is parked on a person right now (T10): an open
 * ask, an approval, a capability hold, each within its own expiry, as the
 * chat's projector answers it (`hasPendingInteractions`). What a room's late
 * ceiling waits on (DOR-3113). False once the run's turn is no longer forwarded.
 *
 * @param runId - The run.
 */
export function runTurnWaitsOnPerson(runId: string): boolean {
  return forwarders.get(runId)?.waitsOnPerson() ?? false;
}

/**
 * Hear a room turn's chat events, from just after its own `turn_start` to its
 * `turn_end`, then its end (T10). Set before the run is handed over, so
 * nothing is missed.
 *
 * @param runId - The run.
 * @param hear - Called with each event. A throw is logged and never reaches the turn.
 * @param ended - Called once, when the events are over; with an error when they broke off.
 * @returns A function that stops listening.
 */
export function watchRunSessionEvents(
  runId: string,
  hear: (event: SessionEvent) => void,
  ended: (err?: Error) => void
): () => void {
  let heard = sessionWatchers.get(runId);
  if (!heard) {
    heard = new Set();
    sessionWatchers.set(runId, heard);
  }
  const watcher = { hear, ended };
  heard.add(watcher);
  return () => {
    const left = sessionWatchers.get(runId);
    left?.delete(watcher);
    if (left?.size !== 0) return;
    sessionWatchers.delete(runId);
    // Nobody reads the turn any more (the room gave up on it): stop reading its chat.
    forwarders.get(runId)?.stop();
  };
}

/**
 * Forward a room turn's chat events to its run's watchers: the events of
 * the turn whose `turn_start` carries `startSeq()`, read off the chat's own
 * stream from `sinceCursor`, taken before the turn was handed to the
 * dispatcher (T10).
 *
 * @param runId - The run.
 * @param chat - The chat's projector, read from where the turn starts.
 * @param sinceCursor - The chat's cursor before the turn launched.
 * @param startSeq - The seq of the turn's own `turn_start`, once stamped.
 * @param onEnd - Called once the forwarding is over, however it ended.
 * @param beforeEnd - Awaited before the turn's `turn_end` and end are told:
 *   the launch's own bookkeeping that must land before the caller reads the
 *   turn as over (a room turn's owner row).
 * @returns A function that stops forwarding: the launch started no turn.
 */
export function forwardRunSessionEvents(
  runId: string,
  chat: {
    subscribe(sinceCursor: number, signal?: AbortSignal): AsyncIterable<SessionEvent>;
    sessionId: string;
    hasPendingInteractions(): boolean;
  },
  sinceCursor: number,
  startSeq: () => number | null,
  onEnd: () => void = () => undefined,
  beforeEnd: () => Promise<void> = async () => undefined
): () => void {
  const abort = new AbortController();
  const stop = (): void => abort.abort();
  const entry = { stop, waitsOnPerson: () => chat.hasPendingInteractions() };
  forwarders.set(runId, entry);
  const tell = (
    each: (watcher: { hear: (e: SessionEvent) => void; ended: (err?: Error) => void }) => void
  ) => {
    for (const watcher of [...(sessionWatchers.get(runId) ?? [])]) {
      try {
        each(watcher);
      } catch (err) {
        logger.warn('[turn-port] a run session event watcher threw', {
          runId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  };
  void (async () => {
    let started = false;
    let failure: Error | undefined;
    try {
      for await (const event of chat.subscribe(sinceCursor, abort.signal)) {
        if (!started) {
          if (event.type === 'turn_start' && 'seq' in event && event.seq === startSeq()) {
            started = true;
          }
          continue;
        }
        if (event.type === 'turn_end') await beforeEnd();
        tell((watcher) => watcher.hear(event));
        if (event.type === 'turn_end') break;
      }
    } catch (err) {
      if (!abort.signal.aborted) failure = err instanceof Error ? err : new Error(String(err));
    } finally {
      if (forwarders.get(runId) === entry) forwarders.delete(runId);
      await beforeEnd().catch(() => undefined);
      onEnd();
      tell((watcher) => watcher.ended(failure));
    }
  })();
  return stop;
}
