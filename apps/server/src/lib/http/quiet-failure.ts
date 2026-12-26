/**
 * A read that fails without its error's words reaching the log.
 *
 * The mount logs an unexpected error as it is, and an error's message can hold a folder, an
 * agent's instructions or an account's detail. A read that wants none of that wraps its work here:
 * the log gets the capability's id and the error's class, and the caller gets the server's own
 * generic answer (`middleware/error-handler.ts`).
 *
 * @module lib/http/quiet-failure
 */
import { CapabilityToolError } from '../../services/core/capabilities/capability-definition.js';
import { logger } from '../logger.js';

/** The generic failure's tool code, with the sentence the server's error answer says. */
export const QUIET_FAILURE_TOOL_REFUSALS = {
  READ_FAILED: { code: 'internal_error', detail: 'DorkOS hit an error. It’s in the server log.' },
} as const;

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
    logger.error('[capabilities] a read failed', {
      id,
      error: err instanceof Error ? err.constructor.name : 'unknown',
    });
    throw new CapabilityToolError({
      code: 'READ_FAILED',
      error: QUIET_FAILURE_TOOL_REFUSALS.READ_FAILED.detail,
    });
  }
}
