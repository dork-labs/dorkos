/**
 * How the canvas document routes still served by hand answer a refusal
 * (DOR-4979): a problem document whose `code` and `detail` come from the words
 * the moved reads share (`services/canvas/doc-channel/doors/doc-refusals.ts`).
 *
 * @module routes/canvas-doc-refusal
 */
import type { Context } from 'hono';
import { problem, type ProblemStatus } from '@dorkos/http-kit';
import {
  docProblemCode,
  type DocRefusal,
} from '../services/canvas/doc-channel/doors/doc-refusals.js';

/**
 * Answer a document route's refusal as a problem document.
 *
 * A status the table does not hold (a `507` storage failure, a `500`) is an
 * `internal_error` carrying its own status. A refusal that something changed
 * since the person reviewed it answers `412`, whatever status the channel gave.
 *
 * @param c - The request's context.
 * @param refusal - What was refused, and why.
 * @returns The response.
 */
export function docRefusalProblem(c: Context, refusal: DocRefusal): Response {
  const code = docProblemCode(refusal);
  return problem(c, code, {
    ...(code === 'precondition_failed' ? {} : { status: refusal.status as ProblemStatus }),
    detail: refusal.detail,
    ...(refusal.retryAfterMs === undefined ? {} : { retryAfterMs: refusal.retryAfterMs }),
  });
}
