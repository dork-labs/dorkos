/** The server's error contract for a runtime on another computer. */
import type { RelayError } from '@dorkos/shared/session-relay';

/** Every code a forwarding runtime throws with. */
export type RemoteRuntimeCode =
  /** A method that would start, steer or stop a turn: the turn port is the door. */
  | 'REMOTE_TURNS_USE_TURN_PORT'
  /** The computer is not present, so nothing can be read from it now. */
  | 'REMOTE_COMPUTER_AWAY'
  /** A write the forwarding runtime cannot carry to the chat's computer. */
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
