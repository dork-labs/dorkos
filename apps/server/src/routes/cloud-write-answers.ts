/** Shared HTTP answers for account writes. */
import type { Context } from 'hono';
import type { ApiEnv } from '../http/api-chain.js';
import {
  cloudWriteRefusal,
  type WriteFailureWording,
} from '../services/core/cloud/cloud-write-refusals.js';

/**
 * Answer a failed cloud write with HTTP 200: the service's own refusal
 * verbatim, or one plain sentence of ours (`cloudWriteRefusal`, which says why
 * it is 200).
 *
 * @param c - The request's context.
 * @param error - The value the write rejected with.
 * @param wording - What was being done, and what to say when it is not served.
 */
export function cloudWriteFailed(c: Context<ApiEnv>, error: unknown, wording: WriteFailureWording) {
  return c.json(cloudWriteRefusal(error, wording));
}
