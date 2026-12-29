/**
 * A capability's own rate limit (`http.rateLimit`): the server's one limiter, keyed as every other
 * limiter is, counted once per request whichever HTTP door it came through. The dispatcher asks
 * it right after the prechecks, where a hand route's limiter middleware stood.
 *
 * A limit may name a budget it shares with a hand route (`http.rateLimit.budget`): the hand route
 * hands its limiter over ({@link setRateBudget}), and a call answered `403` gives its count back
 * ({@link givingBackRefusals}), as that route's own refusals do.
 *
 * @module routes/capability-rate-limit
 */
import type { Context } from 'hono';
import { problem } from '@dorkos/http-kit';
import type { HttpRateBudget } from '@dorkos/shared/capabilities';

import type { ApiEnv } from '../http/api-chain.js';
import { factsRateLimit, type RateLimiter } from '../http/rate-limiter.js';
import type { RequestFacts } from '../http/request-facts.js';
import type {
  CapabilityDefinition,
  CapabilityRegistry,
} from '../services/core/capabilities/index.js';

/** Each registry's limiters by capability id, so its two doors share one count. */
const LIMITERS = new WeakMap<CapabilityRegistry, Map<string, ReturnType<typeof factsRateLimit>>>();

/** Each shared budget's limiter, from the hand routes that count in it. */
const BUDGETS = new Map<HttpRateBudget, RateLimiter>();

/**
 * Hand over the limiter a hand route counts in, for the capabilities that share its budget. An app
 * built later hands over its own, which replaces it.
 *
 * @param name - The budget.
 * @param limiter - The hand route's limiter.
 */
export function setRateBudget(name: HttpRateBudget, limiter: RateLimiter): void {
  BUDGETS.set(name, limiter);
}

/** How to give back the count of a request that spent a shared budget. */
const REFUNDS = new WeakMap<Request, () => void>();

/**
 * Pass a door's answer through, giving a shared budget's count back when it is a `403`.
 *
 * @param c - The request.
 * @param answering - The dispatcher's answer.
 */
export async function givingBackRefusals(
  c: Context<ApiEnv>,
  answering: Promise<Response>
): Promise<Response> {
  const answer = await answering;
  if (answer.status === 403) REFUNDS.get(c.req.raw)?.();
  return answer;
}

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
  const { windowMs, limit, headers, detail, budget } = declared;
  const limiters = LIMITERS.get(registry) ?? new Map<string, ReturnType<typeof factsRateLimit>>();
  LIMITERS.set(registry, limiters);
  const limiter = budget ? BUDGETS.get(budget) : undefined;
  // A shared budget is read each time, since the routes that own it are built after the registry.
  const count = limiter
    ? factsRateLimit({ windowMs, limit, headers, limiter })
    : (limiters.get(capability.id) ?? factsRateLimit({ windowMs, limit, headers }));
  if (!limiter) limiters.set(capability.id, count);
  const verdict = count(facts);
  if (budget) REFUNDS.set(c.req.raw, () => verdict.refund());
  for (const [name, value] of Object.entries(verdict.headers)) c.header(name, value);
  return verdict.allowed ? undefined : problem(c, 'rate_limited', { detail });
}
