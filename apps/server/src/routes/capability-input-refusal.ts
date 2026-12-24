/**
 * What the capability mount answers when a call's input fails its schema (DOR-4978): the
 * generic `400 invalid_request` with the failure's `issues`, or, for a capability that declares
 * `http.inputRefusal`, its route's own `400 invalid_request` with that sentence and no `issues`,
 * as the hand route answered (with the `issues` too where it declares `issues: true`). The
 * sentence is the declaration's, from a closed list (`INPUT_REFUSAL_SENTENCES`), never the input
 * or the schema's own words.
 *
 * @module routes/capability-input-refusal
 */
import type { Context } from 'hono';
import type { z } from 'zod';
import { problem, validationProblem } from '@dorkos/http-kit';
import type { HttpInputRefusal } from '@dorkos/shared/capabilities';

/**
 * Answer a call whose input failed its schema.
 *
 * @param c - The request.
 * @param error - Why the input failed.
 * @param declared - The capability's `http.inputRefusal`, if any. A failure on a field it names
 *   answers that field's sentence; any other, its `detail`.
 * @returns The `400`.
 */
export function inputRefusalProblem(
  c: Context,
  error: z.ZodError,
  declared: HttpInputRefusal | undefined
): Response {
  if (!declared) return validationProblem(c, error);
  // A named field's sentence wins over the rest, whichever check failed first: the hand route
  // checked that field before the others.
  const fields = declared.fields ?? {};
  const named = error.issues
    .map((issue) => issue.path[0])
    .find((field): field is string => typeof field === 'string' && field in fields);
  const detail = named ? fields[named]! : declared.detail;
  // A hand route that answered `validationProblem` with its own sentence kept the issues too.
  if (declared.issues) return validationProblem(c, error, { detail });
  return problem(c, 'invalid_request', { detail });
}
