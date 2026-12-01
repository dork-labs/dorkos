/**
 * The channel's limits between a home and an agent computer (spec
 * `space-computer-contract` §4.8). Each later step adds its limits here, under
 * the names the spec gives them.
 *
 * @module shared/wire/limits
 */

/**
 * Most calls (`tools.call`, `asks.raise`) one agent computer may have in flight
 * on one connection. The home refuses one past the cap with `rate_limited` and
 * counts it as a refusal toward closing the connection. The computer does not
 * wait at the cap yet: keeping further calls waiting in order on the computer
 * comes with step W7's channel limits (spec §4.8).
 */
export const AGENT_COMPUTER_MAX_INFLIGHT_CALLS = 16;
