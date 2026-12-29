/**
 * The chat routes' read guard on the capability mount (`http.sessionReadGuard`): a caller that may
 * not read the chat a call names gets the `404` an unknown chat gets, as `guardSessionParam`
 * answered every route under `/api/sessions/:id/`. Both ask {@link sessionWithheld}.
 *
 * @module routes/capability-session-guard
 */
import type { Context } from 'hono';

import type { ApiEnv } from '../http/api-chain.js';
import type { RequestFacts } from '../http/request-facts.js';
import { parseSessionId } from '../lib/route-utils.js';
import type { CapabilityDefinition } from '../services/core/capabilities/index.js';
import { sessionWithheld } from './session-read-guard.js';
import { sessionNotFound } from './session-route-replies.js';

/** One field of an input, whatever its shape. */
function fieldOf(input: unknown, field: string): unknown {
  return typeof input === 'object' && input !== null && Object.hasOwn(input, field)
    ? (input as Record<string, unknown>)[field]
    : undefined;
}

/**
 * The guard's `404`, or `undefined` to go on: for a surface that declares no guard, a chat the
 * caller may read, and an id that is not one, which the capability's own schema refuses.
 *
 * On its own path the chat is the path's, so a body of any shape changes nothing. By id it is the
 * input's. The input as the schema reads it is asked too, so a schema that rewrites the field can
 * never name a chat the guard did not see.
 *
 * @param c - The request.
 * @param capability - The capability being called.
 * @param call - Its raw input, and whether it came through the capability's own REST path.
 * @param facts - The request's facts.
 */
export function sessionGuardAnswer(
  c: Context<ApiEnv>,
  capability: Pick<CapabilityDefinition, 'input' | 'surfaces'>,
  call: { readonly input: unknown; readonly rest?: boolean },
  facts: RequestFacts
): Response | undefined {
  const http = capability.surfaces.http;
  const field = http?.sessionReadGuard;
  if (!http || field === undefined) return undefined;
  const segment =
    Object.entries(http.params ?? {}).find(([, filled]) => filled === field)?.[0] ?? field;
  const parsed = capability.input.safeParse(call.input);
  const named = [
    call.rest ? c.req.param(segment) : fieldOf(call.input, field),
    parsed.success ? fieldOf(parsed.data, field) : undefined,
  ];
  return withheldFrom(facts, named) ? sessionNotFound(c) : undefined;
}

/** Whether any of these names a chat this caller may not read. */
function withheldFrom(facts: RequestFacts, named: readonly unknown[]): boolean {
  return named.some((raw) => {
    const sessionId = parseSessionId(raw);
    return sessionId !== null && sessionWithheld(facts, sessionId);
  });
}

/**
 * The guard's `404` for a held call as it commits, asked of whoever confirmed it. Its input was
 * accepted before it was held, so the chat is the one the input names, on either door.
 *
 * @param c - The request that asked, whose answer this is.
 * @param capability - The capability that was held.
 * @param call - The held call.
 * @param confirming - The confirming request's facts.
 */
export function heldSessionGuardAnswer(
  c: Context<ApiEnv>,
  capability: Pick<CapabilityDefinition, 'input' | 'surfaces'>,
  call: { readonly input: unknown },
  confirming: RequestFacts
): Response | undefined {
  const field = capability.surfaces.http?.sessionReadGuard;
  if (field === undefined) return undefined;
  const parsed = capability.input.safeParse(call.input);
  const named = [
    fieldOf(call.input, field),
    parsed.success ? fieldOf(parsed.data, field) : undefined,
  ];
  return withheldFrom(confirming, named) ? sessionNotFound(c) : undefined;
}
