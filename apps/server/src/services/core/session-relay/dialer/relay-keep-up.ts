/**
 * The dialer's memory for keeping an agent-computer pin connected (spec
 * `space-computer-contract` §4.3, step W4): whether it is kept up, the one
 * pending redial, the backoff, and why the last dial failed.
 *
 * A failed dial is named once per run of failures of one kind, in the log
 * and, for a refusal that came after the secret was sent, to the listener.
 * Nothing here stops the dialing: only {@link RelayKeepUp.stop}, which the
 * dialer calls when something on this computer changed, does.
 *
 * @module services/core/session-relay/dialer/relay-keep-up
 */
import { logger } from '../../../../lib/logger.js';
import { RelayBackoff, type RelayBackoffClock, type RelayHomeProblem } from './relay-backoff.js';

/** What the log says, once per run of failures of one kind. */
const PROBLEM_SAYS: Record<RelayHomeProblem, string> = {
  unreachable: 'The home could not be reached; dialing again',
  unrecognised: 'The home does not recognise this computer; dialing again',
  unproved: 'The server at the home’s address could not prove it is the home; dialing again',
};

/** A refusal the home gave after the secret was sent. */
export type RelayHomeRefusal = Exclude<RelayHomeProblem, 'unreachable'>;

/** Whether a pin is kept up, and when it dials next. */
export class RelayKeepUp {
  private kept = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly backoff: RelayBackoff;
  private problem: RelayHomeProblem | null = null;

  /**
   * Hold the clock and the listener.
   *
   * @param clock - The clock and random source for the backoff.
   * @param onRefusal - Told once per run of refusals of one kind.
   */
  constructor(
    clock: RelayBackoffClock,
    private readonly onRefusal: (refusal: RelayHomeRefusal) => void
  ) {
    this.backoff = new RelayBackoff(clock);
  }

  /** Why the last dial failed, or `null` once a connection has proved itself. */
  get homeProblem(): RelayHomeProblem | null {
    return this.problem;
  }

  /** Keep the pin up, from a fresh start: the next wait is the first. */
  start(): void {
    this.kept = true;
    this.clearTimer();
    this.backoff.reset();
  }

  /** Stop keeping it up, and drop any pending redial. */
  stop(): void {
    this.kept = false;
    this.clearTimer();
  }

  /** A connection proved itself. */
  proved(): void {
    this.backoff.connected();
    this.problem = null;
  }

  /**
   * A dial or a connection ended. Name the failure, if any; while kept up,
   * call `redial` after the backoff's wait.
   *
   * @param failure - Why the dial failed; `null` for a proved connection that ended.
   * @param redial - Dial again; called only while still kept up.
   */
  ended(failure: RelayHomeProblem | null, redial: () => void): void {
    if (failure) this.show(failure);
    if (!this.kept) return;
    this.clearTimer();
    this.timer = unrefTimer(
      setTimeout(() => {
        this.timer = null;
        if (this.kept) redial();
      }, this.backoff.next(failure))
    );
  }

  private show(problem: RelayHomeProblem): void {
    if (problem === this.problem) return;
    this.problem = problem;
    logger.warn(`[SessionRelay] ${PROBLEM_SAYS[problem]}`);
    if (problem === 'unreachable') return;
    try {
      this.onRefusal(problem);
    } catch (error) {
      logger.warn('[SessionRelay] A relay listener failed', { error: (error as Error).name });
    }
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}

/**
 * Let a timer never hold the process open on its own.
 *
 * @param timer - The timer.
 */
export function unrefTimer(timer: ReturnType<typeof setTimeout>): ReturnType<typeof setTimeout> {
  (timer as { unref?: () => void }).unref?.();
  return timer;
}
