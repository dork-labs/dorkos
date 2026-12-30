/**
 * Why a move to another account could not start (spec `claude-account-fleet`
 * D9, "Carry-over"), apart from `carry-over.ts` so the move's launch can throw
 * it too.
 *
 * @module services/session/fleet/carry-over-error
 */
import { logger } from '../../../lib/logger.js';

/** Why a carry-over could not start, with the status a route answers. */
export class CarryOverError extends Error {
  /**
   * Build a refusal.
   *
   * @param status - The HTTP status a route answers.
   * @param code - A stable machine-readable code.
   * @param message - The sentence shown to a person.
   */
  constructor(
    readonly status: 400 | 409,
    readonly code: string,
    message: string
  ) {
    super(message);
    this.name = 'CarryOverError';
  }
}

/**
 * The refusal for a chat whose own records cannot be read or saved for the chat that would continue
 * it: nothing moves, and the old chat stays as it was.
 *
 * @param sessionId - The chat that was to be continued.
 * @param cause - What went wrong, for the log.
 */
export function recordsUnreadable(sessionId: string, cause: unknown): CarryOverError {
  logger.warn('[carry-over] could not carry a chat’s records; the chat stays', {
    sessionId,
    err: cause instanceof Error ? cause.message : String(cause),
  });
  return new CarryOverError(
    409,
    'RECORDS_UNREADABLE',
    'DorkOS couldn’t read this chat’s records. Try again.'
  );
}
