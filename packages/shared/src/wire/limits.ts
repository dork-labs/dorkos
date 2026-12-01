/**
 * The channel's limits between a home and an agent computer (spec
 * `space-computer-contract` §4.8). Each later step adds its limits here, under
 * the names the spec gives them.
 *
 * @module shared/wire/limits
 */

/**
 * Most calls of {@link AGENT_COMPUTER_CAPPED_CALLS} one agent computer may have
 * in flight with its home, counted per computer across all its connections
 * (step W7): a call keeps its place until the home has finished it, whichever
 * connection it came on. The home refuses one past the cap with
 * `rate_limited`. The computer keeps further calls waiting in order, and
 * leaves room for the calls its home says are still running from an earlier
 * connection (`computer.status`'s answer).
 */
export const AGENT_COMPUTER_MAX_INFLIGHT_CALLS = 16;

/**
 * The calls that hold a place under {@link AGENT_COMPUTER_MAX_INFLIGHT_CALLS},
 * read by both sides. Every other call is outside the count: `tools.list`
 * answers at once, and `computer.status`, `run.fact` and `records.put` have
 * lanes of their own.
 */
export const AGENT_COMPUTER_CAPPED_CALLS: readonly string[] = ['tools.call', 'asks.raise'];

/** Most turns one agent computer runs at once, and so most runs one `computer.status` holds. */
export const AGENT_COMPUTER_MAX_TURNS = 64;
