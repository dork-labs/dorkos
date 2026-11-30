/**
 * Why a move to another account could not start (spec `claude-account-fleet`
 * D9, "Carry-over"), apart from `carry-over.ts` so the move's launch can throw
 * it too.
 *
 * @module services/session/fleet/carry-over-error
 */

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
