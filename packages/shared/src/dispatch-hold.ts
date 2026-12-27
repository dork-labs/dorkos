/**
 * The handshake a turn's launch and its runtime hold before the words go out.
 *
 * @module shared/dispatch-hold
 */
import type { QueuedWaitingOn, StreamEvent } from './types.js';
import { STOPPED_BEFORE_START } from './schemas.js';

/**
 * The two answers a runtime gives `MessageOpts.dispatchHold`, and the
 * last question it asks before it sends the words.
 */
export interface DispatchHoldHandshake {
  /** The turn may start. Await it before sending the words: it settles once the turn is recorded (D20). */
  proceed(): void | Promise<void>;
  /**
   * Ask once, last, just before the words go out. True: a person stopped the
   * turn while it was starting, so send nothing and end it as stopped.
   */
  stopAsked?(): boolean;
  /**
   * Starting the turn now would end background work: keep the message queued.
   *
   * @param waitingOn - What it waits on, for the person to see
   * @returns False when the caller has stopped waiting for an answer and the
   *   turn is already under way; the runtime must then go on with the turn
   *   (or yield an error), never end its stream silently
   */
  hold(waitingOn: QueuedWaitingOn): boolean;
}

/**
 * The end of a turn a person stopped before its words went out: stopped, with
 * no error, because nothing went wrong (DOR-5295).
 *
 * @param sessionId - The session whose turn was stopped.
 */
export async function* stoppedBeforeStart(sessionId: string): AsyncGenerator<StreamEvent> {
  yield {
    type: 'session_status',
    data: { sessionId, terminalReason: STOPPED_BEFORE_START, stopWasRequested: true },
  };
  yield { type: 'done', data: { sessionId } };
}
