/**
 * A capability's own rate limit (`http.rateLimit`): the server's one limiter, keyed as every other
 * limiter is, counted once per request whichever HTTP door it came through. The dispatcher asks
 * it right after the prechecks, where a hand route's limiter middleware stood.
 *
 * @module routes/capability-rate-limit
 */
import type { Context } from 'hono';
import { problem } from '@dorkos/http-kit';

import type { ApiEnv } from '../http/api-chain.js';
import { factsRateLimit } from '../http/rate-limiter.js';
import type { RequestFacts } from '../http/request-facts.js';
import type {
  CapabilityDefinition,
  CapabilityRegistry,
} from '../services/core/capabilities/index.js';

/** Each registry's limiters by capability id, so its two doors share one count. */
const LIMITERS = new WeakMap<CapabilityRegistry, Map<string, ReturnType<typeof factsRateLimit>>>();

/**
 * Count one request against its capability's limit and set the limit's headers on the answer.
 *
 * @param c - The request.
 * @param registry - The live registry, which the count belongs to.
 * @param capability - The capability being called.
 * @param facts - The request's facts.
 * @returns The `429`, or `undefined` to go on.
 */
export function rateLimitAnswer(
  c: Context<ApiEnv>,
  registry: CapabilityRegistry,
  capability: Pick<CapabilityDefinition, 'id' | 'surfaces'>,
  facts: RequestFacts
): Response | undefined {
  const declared = capability.surfaces.http?.rateLimit;
  if (!declared) return undefined;
  const { windowMs, limit, headers, detail } = declared;
  const limiters = LIMITERS.get(registry) ?? new Map<string, ReturnType<typeof factsRateLimit>>();
  LIMITERS.set(registry, limiters);
  const count = limiters.get(capability.id) ?? factsRateLimit({ windowMs, limit, headers });
  limiters.set(capability.id, count);
  const verdict = count(facts);
  for (const [name, value] of Object.entries(verdict.headers)) c.header(name, value);
  return verdict.allowed ? undefined : problem(c, 'rate_limited', { detail });
}
