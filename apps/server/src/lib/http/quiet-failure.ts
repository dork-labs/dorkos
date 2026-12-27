/**
 * Run a moved hand route's read so that a failure inside it keeps the hand route's answer and
 * leaves none of the error's words in the log ({@link module:lib/http/unexpected-failure}): an
 * error's message can hold a folder, an agent's instructions or an account's detail.
 *
 * @module lib/http/quiet-failure
 */
import {
  CapabilityToolError,
  ownRefusals,
} from '../../services/core/capabilities/capability-definition.js';
import { logUnexpectedFailure, UNEXPECTED_FAILURE } from './unexpected-failure.js';

const failure = ownRefusals(UNEXPECTED_FAILURE);

/** The `httpErrors` a capability that reads {@link quietly} declares. */
export const QUIET_FAILURE_ERRORS = failure.httpErrors;

/**
 * Run a read; a refusal passes through, and any other error is logged by its class alone.
 *
 * @param id - The capability reading.
 * @param read - The read.
 */
export async function quietly<T>(id: string, read: () => T | Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (err) {
    if (err instanceof CapabilityToolError) throw err;
    logUnexpectedFailure(id, err);
    throw failure.refuse('UNEXPECTED_FAILURE');
  }
}
