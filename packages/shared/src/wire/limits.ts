/**
 * The channel's limits between a home and an agent computer (spec
 * `space-computer-contract` §4.8). Each later step adds its limits here, under
 * the names the spec gives them.
 *
 * @module shared/wire/limits
 */

/**
 * Most calls (`tools.call`, `asks.raise`) one agent computer may have in flight
 * on one connection. The computer keeps further calls waiting in order; the
 * home refuses one past the cap with `rate_limited` and counts it as a refusal,
 * so a computer that ignores the cap is closed like any other that keeps
 * sending what it should not.
 */
export const AGENT_COMPUTER_MAX_INFLIGHT_CALLS = 16;
