/**
 * Throttles for `POST /api/telemetry/forget` (DOR-5010).
 *
 * A forget spends a PostHog person delete, so three limits stand in front of
 * it: one per client IP, one per anonymous id, and one ceiling for the whole
 * route. A real install forgets itself rarely (a person clicks a button), so
 * every number here is small. A refusal is the same `429` for every id, so a
 * limit never says whether an id was known.
 *
 * ## Privacy
 *
 * The client IP and the id are held only as keys in process-local counters
 * (a count and a timestamp each), never stored, logged or forwarded.
 *
 * Instance-local by design, like every site throttle (see
 * `lib/rate-limit/fixed-window`): the "global" ceiling is per warm instance,
 * so it is friction against a flood, not an exact cap.
 *
 * @module lib/telemetry/forget-rate-limit
 */
import { createFixedWindowLimiter, type RateLimitDecision } from '@/lib/rate-limit/fixed-window';
import { createPerIpLimiter } from '@/lib/rate-limit/per-ip-limiter';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** Forget requests one client IP may send per {@link FORGET_IP_RATE_WINDOW_MS}. */
export const FORGET_IP_RATE_LIMIT = 5;

/** Per-IP window: one hour. */
export const FORGET_IP_RATE_WINDOW_MS = HOUR_MS;

/** Forget requests one anonymous id may receive per {@link FORGET_ID_RATE_WINDOW_MS}. */
export const FORGET_ID_RATE_LIMIT = 3;

/** Per-id window: one day. */
export const FORGET_ID_RATE_WINDOW_MS = DAY_MS;

/** Forget requests the whole route accepts per {@link FORGET_GLOBAL_RATE_WINDOW_MS}. */
export const FORGET_GLOBAL_RATE_LIMIT = 2000;

/** Global window: one day. */
export const FORGET_GLOBAL_RATE_WINDOW_MS = DAY_MS;

/** The single bucket key the global ceiling counts under. */
const GLOBAL_KEY = 'forget';

const ipLimiter = createPerIpLimiter({
  limit: FORGET_IP_RATE_LIMIT,
  windowMs: FORGET_IP_RATE_WINDOW_MS,
});

const idLimiter = createFixedWindowLimiter({
  limit: FORGET_ID_RATE_LIMIT,
  windowMs: FORGET_ID_RATE_WINDOW_MS,
});

const globalLimiter = createFixedWindowLimiter({
  limit: FORGET_GLOBAL_RATE_LIMIT,
  windowMs: FORGET_GLOBAL_RATE_WINDOW_MS,
  maxKeys: 1,
});

/**
 * Spend one forget request for the request's client IP.
 *
 * @param request - The incoming forget request, read for its proxy headers only.
 * @param now - Current epoch milliseconds. Defaults to `Date.now()`.
 * @returns Whether the request may proceed, and when to retry if not.
 */
export function consumeForgetIpQuota(request: Request, now?: number): RateLimitDecision {
  return ipLimiter.consume(request, now);
}

/**
 * Spend one forget request for an anonymous id. Ids are compared without case,
 * so one id in two spellings shares one bucket.
 *
 * @param distinctId - The validated anonymous id.
 * @param now - Current epoch milliseconds. Defaults to `Date.now()`.
 * @returns Whether the request may proceed, and when to retry if not.
 */
export function consumeForgetIdQuota(distinctId: string, now?: number): RateLimitDecision {
  return idLimiter.consume(distinctId.toLowerCase(), now);
}

/**
 * Spend one forget request against the route's daily ceiling.
 *
 * @param now - Current epoch milliseconds. Defaults to `Date.now()`.
 * @returns Whether the request may proceed, and when to retry if not.
 */
export function consumeForgetGlobalQuota(now?: number): RateLimitDecision {
  return globalLimiter.consume(GLOBAL_KEY, now);
}

/** @internal Exported for testing only — clears every forget throttle. */
export function resetForgetRateLimits(): void {
  ipLimiter.reset();
  idLimiter.reset();
  globalLimiter.reset();
}
