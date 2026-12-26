/**
 * What a moved hand route answered when something inside it threw (DOR-4978): the server's own
 * `500 internal_error` sentence, from the request chain's error handler
 * (`middleware/error-handler.ts`). The mount's sentence for an error a handler lets out is a
 * different one, so a capability that keeps its route's answers catches the error itself.
 *
 * @module lib/http/unexpected-failure
 */
import { logger } from '../logger.js';

/** The refusal to spread into a capability's `ownRefusals` table. */
export const UNEXPECTED_FAILURE = {
  UNEXPECTED_FAILURE: {
    status: 500,
    code: 'internal_error',
    detail: 'DorkOS hit an error. It’s in the server log.',
    when: 'DorkOS hit an error',
  },
} as const;

/**
 * Log an error a capability did not expect: which capability, the error's class and our own code.
 * Never its message or stack, which can carry a path or a secret.
 *
 * @param capabilityId - The capability that failed.
 * @param error - What was thrown.
 */
export function logUnexpectedFailure(capabilityId: string, error: unknown): void {
  logger.error('[Capabilities] A capability failed unexpectedly', {
    capabilityId,
    error: error instanceof Error ? error.name : 'unknown',
    code: 'UNEXPECTED_FAILURE',
  });
}
