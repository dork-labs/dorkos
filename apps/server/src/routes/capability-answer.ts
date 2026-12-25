/**
 * How a capability's result becomes its HTTP answer: the status and the headers its surface
 * declares (`HttpSurface.success`, `successes`, `location`), for the dispatcher (`capability-dispatch.ts`).
 *
 * @module routes/capability-answer
 */
import type { Context } from 'hono';
import type { HttpSuccessStatus, HttpSurface } from '@dorkos/shared/capabilities';

import type { ApiEnv } from '../http/api-chain.js';

/**
 * A `Location` for a created thing (`http.location`): each `{name}` filled from
 * the answer's string field of that name, encoded. `undefined` when the surface
 * declares none or the answer lacks a field it names.
 *
 * @param template - The surface's `location`, e.g. `/api/pages/{pageId}`.
 * @param result - The capability's answer.
 */
function locationOf(template: string | undefined, result: unknown): string | undefined {
  if (!template || typeof result !== 'object' || result === null) return undefined;
  const fields = result as Record<string, unknown>;
  let missing = false;
  const where = template.replace(/\{([^}]+)\}/g, (_, name: string) => {
    const value = fields[name];
    if (typeof value !== 'string' || value.length === 0) missing = true;
    return encodeURIComponent(typeof value === 'string' ? value : '');
  });
  return missing ? undefined : where;
}

/**
 * Answer one call that ran.
 *
 * @param c - The request the answer is for.
 * @param call - Its declared success status, and whether it came through the capability's own
 *   REST path (`rest`, never `/invoke`).
 * @param http - The capability's HTTP surface, if it has one.
 * @param result - What the handler answered.
 * @param picked - The declared status the handler picked for this call (`http.successes`), if any.
 */
export function answerSuccess(
  c: Context<ApiEnv>,
  call: { readonly success: HttpSuccessStatus; readonly rest?: boolean },
  http: HttpSurface | undefined,
  result: unknown,
  picked?: HttpSuccessStatus
): Response {
  const where = call.rest ? locationOf(http?.location, result) : undefined;
  if (where) c.header('Location', where);
  const status = (call.rest ? picked : undefined) ?? call.success;
  return status === 204 ? c.body(null, 204) : c.json(result, status);
}
