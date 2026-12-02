/**
 * Why a forwarding runtime refused or failed (spec `space-computer-contract`
 * §6.2, step W8): one error class with a stable code, so a caller tells a
 * refusal apart from a fault without reading words.
 *
 * @module services/core/hub-relay/forwarding-runtime/remote-errors
 */
import type { RelayError } from '@dorkos/shared/session-relay';

/** Every code a forwarding runtime throws with. */
export type RemoteRuntimeCode =
  /** A method that would start, steer or stop a turn: the turn port is the door. */
  | 'REMOTE_TURNS_USE_TURN_PORT'
  /** The computer is not present, so nothing can be read from it now. */
  | 'REMOTE_COMPUTER_AWAY'
  /** A write that needs the chat's binding, which comes with step W15. */
  | 'REMOTE_CHAT_NOT_BOUND'
  /** A folder the computer never reported: no home path crosses. */
  | 'REMOTE_PATH_UNKNOWN'
  /** The read failed on the wire or on the computer; `wire` says how. */
  | 'REMOTE_READ_FAILED';

/** A forwarding runtime's refusal or failure. */
export class RemoteRuntimeError extends Error {
  /**
   * Say why a forwarding runtime refused or failed.
   *
   * @param code - Why, as a stable code.
   * @param message - Why, in words a person can read.
   * @param wire - The refusal the wire carried, when there was one.
   */
  constructor(
    readonly code: RemoteRuntimeCode,
    message: string,
    readonly wire?: RelayError
  ) {
    super(message);
    this.name = 'RemoteRuntimeError';
  }
}

/** The refusal of every method that would start, steer or stop a turn. */
export function turnsUseTurnPort(method: string): RemoteRuntimeError {
  return new RemoteRuntimeError(
    'REMOTE_TURNS_USE_TURN_PORT',
    `A chat on another computer runs its turns through the turn port, not ${method}.`
  );
}

/** The computer is away. */
export function computerAway(): RemoteRuntimeError {
  return new RemoteRuntimeError('REMOTE_COMPUTER_AWAY', 'That computer is away right now.');
}

/** A write that needs the chat's binding to its computer (step W15). */
export function chatNotBound(method: string): RemoteRuntimeError {
  return new RemoteRuntimeError(
    'REMOTE_CHAT_NOT_BOUND',
    `${method} needs the chat to be bound to its computer, which is not built yet.`
  );
}

/** A folder the computer never reported. */
export function pathUnknown(): RemoteRuntimeError {
  return new RemoteRuntimeError(
    'REMOTE_PATH_UNKNOWN',
    'That folder is not one the other computer reported.'
  );
}

/** A read that failed on the wire or on the computer. */
export function readFailed(error: RelayError): RemoteRuntimeError {
  return new RemoteRuntimeError('REMOTE_READ_FAILED', error.message, error);
}
