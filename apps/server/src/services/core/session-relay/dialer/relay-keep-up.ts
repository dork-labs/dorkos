/**
 * The dialer's memory for keeping an agent-computer pin connected (spec
 * `space-computer-contract` §4.3, step W4): whether it is kept up, the one
 * pending redial, the backoff, and why the last dial failed.
 *
 * A failed dial is named once per run of failures of one kind, in the log
 * and, for a refusal that came after the secret was sent, to the listener.
 * Nothing here stops the dialing: only {@link RelayKeepUp.stop} and
 * {@link RelayKeepUp.forget}, which the dialer calls when something on this
 * computer changed, do. A fresh start or a close forgets the last failure.
 * The dialer hands in only an agent-computer pin's failures, so a `computer`
 * pin's dials name nothing here.
 *
 * @module services/core/session-relay/dialer/relay-keep-up
 */
import { logger } from '../../../../lib/logger.js';
import {
  RelayBackoff,
  type RelayBackoffClock,
  type RelayHomeProblem,
  type RelayHomeRefusal,
  isHomeRefusal,
} from './relay-backoff.js';

/** What the log says about a failed dial. */
const PROBLEM_SAYS: Record<RelayHomeProblem, string> = {
  unreachable: 'The home could not be reached',
  unrecognised: 'The home does not recognise this computer',
  unproved: 'The server at the home’s address could not prove it is the home',
  outdated: 'The home and this computer share no relay version',
  duplicate: 'Another copy of this computer is connected to the home',
};

/**
 * What a handshake that failed shows as. Signed by the pinned key, a refusal
 * or a welcome naming a version this build never offered both mean the two
 * builds share no version: `outdated`, which starts no run of refusals and
 * writes no audit entry. Anything else failed the pinned key: `unproved`. The
 * signature is checked before the version (`finishComputerHandshake`), so an
 * unsigned version is never `outdated`.
 *
 * @param reason - Why `finishComputerHandshake` failed.
 */
export function handshakeFailure(
  reason: 'unverified' | 'refused' | 'bad-version'
): RelayHomeProblem {
  return reason === 'unverified' ? 'unproved' : 'outdated';
}

/**
 * The log line for a failed dial.
 *
 * @param problem - Why the dial failed.
 */
export function relayProblemLine(problem: RelayHomeProblem): string {
  return `[SessionRelay] ${PROBLEM_SAYS[problem]}`;
}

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
   * @param onRefusedDial - Told on every dial the home's address refused.
   */
  constructor(
    clock: RelayBackoffClock,
    private readonly onRefusal: (refusal: RelayHomeRefusal) => void,
    private readonly onRefusedDial: () => void = () => undefined
  ) {
    this.backoff = new RelayBackoff(clock);
  }

  /** Why the last dial failed, or `null` once a connection has proved itself. */
  get homeProblem(): RelayHomeProblem | null {
    return this.problem;
  }

  /** Keep the pin up, from a fresh start: the next wait is the first, and no failure is named yet. */
  start(): void {
    this.kept = true;
    this.clearTimer();
    this.backoff.reset();
    this.problem = null;
  }

  /** Stop keeping it up, and drop any pending redial. */
  stop(): void {
    this.kept = false;
    this.clearTimer();
  }

  /** Stop, and forget the last failure: the connection was closed on purpose. */
  forget(): void {
    this.stop();
    this.problem = null;
  }

  /**
   * A connection proved itself. For a copy its home refused, that is not yet
   * a connection: it counts only once the home takes a status
   * ({@link accepted}), so a run of refusals is named once and stretched.
   */
  proved(): void {
    if (this.problem === 'duplicate') return;
    this.backoff.connected();
    this.problem = null;
  }

  /** The home took this computer's status: it is the live copy. */
  accepted(): void {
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
    // Each dial the home's address refused is counted for the home to hear of (W6).
    if (failure === 'unrecognised' || failure === 'unproved') this.tell(this.onRefusedDial);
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
    logger.warn(`${relayProblemLine(problem)}${this.kept ? '; dialing again' : ''}`);
    if (!isHomeRefusal(problem)) return;
    try {
      this.onRefusal(problem);
    } catch (error) {
      logger.warn('[SessionRelay] A relay listener failed', { error: (error as Error).name });
    }
  }

  /** Run a listener; its throw is logged, never the dialer's. */
  private tell(listener: () => void): void {
    try {
      listener();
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
