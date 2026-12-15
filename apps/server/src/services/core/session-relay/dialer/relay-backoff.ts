/**
 * How long an agent computer waits before it dials its home again (spec
 * `space-computer-contract` §4.3, step W4): 1 second, doubling to at most 60
 * seconds, each wait shortened by up to 20% at random so a home's computers do
 * not all dial back at the same moment, the first wait included. A proved
 * connection that stayed up for 5 minutes starts the count again.
 *
 * Refusals the home gives after the secret was sent (it does not know the
 * secret, or it cannot prove it is the home) are retried like any failure and
 * never stop the dialing. After 24 hours of nothing but those, the wait grows
 * to about an hour; a proved connection or a fresh start
 * ({@link RelayBackoff.reset}) ends the stretch.
 *
 * Pure: the clock and the random source are handed in.
 *
 * @module services/core/session-relay/dialer/relay-backoff
 */
import type { SessionRelayStatus } from '@dorkos/shared/session-relay-link';

/** The first wait after a failed dial or a drop. */
const RELAY_BACKOFF_FIRST_MS = 1_000;

/** The longest wait while the home is being reached. */
const RELAY_BACKOFF_MAX_MS = 60_000;

/** The largest share each wait is shortened by, at random. */
const RELAY_BACKOFF_JITTER = 0.2;

/** How long a proved connection must stay up before the count starts again. */
const RELAY_BACKOFF_RESET_AFTER_MS = 5 * 60_000;

/**
 * How long refusals must go on, unbroken, before the wait grows.
 *
 * @internal Exported for testing.
 */
export const RELAY_REFUSED_STRETCH_AFTER_MS = 24 * 60 * 60_000;

/**
 * The wait once refusals have gone on that long.
 *
 * @internal Exported for testing.
 */
export const RELAY_REFUSED_WAIT_MS = 60 * 60_000;

/**
 * Where a dial stands when it failed, as the computer shows it:
 * - `unreachable`: no answer from the home, or one that is neither below;
 * - `unrecognised`: the home answered 401, so it does not know this
 *   computer's secret;
 * - `unproved`: the server at the home's address could not prove it is the
 *   home this computer pinned;
 * - `outdated`: the home signed a refusal that names a newer relay version;
 * - `duplicate`: the home refused this computer's status, because another copy
 *   of this computer is its live connection.
 *
 * Only `unrecognised`, `unproved` and `duplicate` make a run of refusals; any
 * other failure breaks one.
 */
export type RelayHomeProblem = NonNullable<SessionRelayStatus['homeProblem']>;

/** A refusal from the home after the secret was sent: written to the audit log once per run. */
export type RelayHomeRefusal = Extract<RelayHomeProblem, 'unrecognised' | 'unproved' | 'duplicate'>;

/**
 * Whether a failure is a refusal from the home, which makes a run of refusals.
 *
 * @param problem - The failure.
 */
export const isHomeRefusal = (problem: RelayHomeProblem): problem is RelayHomeRefusal =>
  problem === 'unrecognised' || problem === 'unproved' || problem === 'duplicate';

/** The clock and the random source. */
export interface RelayBackoffClock {
  now: () => number;
  /** A number in [0, 1). */
  random: () => number;
}

/** The waits between dials, for one dialer. */
export class RelayBackoff {
  private attempt = 0;
  /** When the current unbroken run of refusals began, or `null`. */
  private refusedSince: number | null = null;
  /** When the current proved connection began, or `null` when none is up. */
  private upSince: number | null = null;

  /**
   * Hold the clock.
   *
   * @param clock - See {@link RelayBackoffClock}.
   */
  constructor(private readonly clock: RelayBackoffClock) {}

  /**
   * A dial failed, or a connection ended: how long to wait before the next.
   *
   * @param problem - Why, when the dial failed; `null` for a proved connection that ended.
   */
  next(problem: RelayHomeProblem | null): number {
    const now = this.clock.now();
    if (this.upSince !== null && now - this.upSince >= RELAY_BACKOFF_RESET_AFTER_MS) {
      this.attempt = 0;
    }
    this.upSince = null;
    if (problem !== null && isHomeRefusal(problem)) this.refusedSince ??= now;
    else if (problem !== null) this.refusedSince = null;
    const stretched =
      this.refusedSince !== null && now - this.refusedSince >= RELAY_REFUSED_STRETCH_AFTER_MS;
    const base = stretched
      ? RELAY_REFUSED_WAIT_MS
      : Math.min(RELAY_BACKOFF_MAX_MS, RELAY_BACKOFF_FIRST_MS * 2 ** this.attempt);
    this.attempt = Math.min(this.attempt + 1, 32);
    return Math.round(base * (1 - RELAY_BACKOFF_JITTER * this.clock.random()));
  }

  /** A connection proved itself: refusals are over, and its time up starts now. */
  connected(): void {
    this.refusedSince = null;
    this.upSince = this.clock.now();
  }

  /** Start over: the next wait is the first. */
  reset(): void {
    this.attempt = 0;
    this.refusedSince = null;
    this.upSince = null;
  }
}
