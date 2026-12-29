/**
 * The handshake a turn's launch and its runtime hold before the words go out.
 *
 * @module shared/dispatch-hold
 */
import type { MessageOpts } from './agent-runtime.js';
import type { QueuedWaitingOn, StreamEvent } from './types.js';
import { TURN_NOT_STARTED_CODE } from './constants.js';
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

/*
 * Asking a runtime for the program a turn needs, before the turn starts. A
 * computer runs only so many agent programs at once. A turn gets its program
 * first and is built after, so everything it runs with is read when it starts.
 * Until then the message stays in its queue.
 */
/** Who asks for a program, and for how long. */
export interface TurnSlotAsk {
  /** When the message was sent, epoch ms: its place in line. */
  since: number;
  /** When to stop waiting, epoch ms. */
  until: number;
  /** A person's own turn: ahead of agent work. */
  goesFirst: boolean;
  /** The turn itself, when it is already starting: who started it decides, not `goesFirst`. */
  turn?: MessageOpts;
  /** Read before the program is given: false when the message is gone or cannot start now. */
  isWanted(): boolean;
  /**
   * Told once, unless the wait was cancelled.
   *
   * @param release - Gives the program back; absent when none came free in time
   *   or it was not wanted any more
   */
  onAnswer(release: (() => void) | undefined): void;
}

/**
 * A program is free, held for this chat until `release` is called; or every one
 * is busy, and {@link TurnSlotAsk.onAnswer} will say.
 */
export type TurnSlotAnswer = { ready: true; release(): void } | { ready: false; cancel(): void };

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

/**
 * Why a turn never started, carried in the error's `reason`. The error's
 * message is written for the person in the refusing chat; a chat that sent the
 * message needs different words, chosen from this.
 */
export type TurnRefusal =
  | 'warm-ceiling'
  | 'caller-revoked'
  | 'pending-interaction'
  | 'crash-loop'
  | 'account-pin'
  | 'package-command-unavailable'
  | 'runtime-not-ready'
  | 'start-not-recorded'
  | 'stopped-before-start';

/**
 * The terminal pair for a turn refused before any output: an `error` carrying
 * {@link TURN_NOT_STARTED_CODE}, then `done`, so the projector settles rather
 * than pinning `streaming` on a turn that never ran.
 *
 * @param sessionId - The session whose turn was refused.
 * @param refusal - Why, for anyone but the person in this chat.
 * @param message - What the person in this chat reads.
 * @param details - The raw cause, for logs and the error's detail line.
 */
export function* turnNotStarted(
  sessionId: string,
  refusal: TurnRefusal,
  message: string,
  details?: string
): Generator<StreamEvent> {
  yield {
    type: 'error',
    data: {
      message,
      code: TURN_NOT_STARTED_CODE,
      reason: refusal,
      category: 'execution_error',
      ...(details !== undefined ? { details } : {}),
    },
  };
  yield { type: 'done', data: { sessionId } };
}
