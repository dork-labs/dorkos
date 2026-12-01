/**
 * The computer's side of the in-flight cap (spec `space-computer-contract`
 * §4.8, step W7, DOR-5288): at most `AGENT_COMPUTER_MAX_INFLIGHT_CALLS` calls
 * (`tools.call`, `asks.raise`) in flight with the home, and the rest waiting
 * here in the order they were made.
 *
 * A place is freed only when its call is answered or the connection ends,
 * never on a timeout of this side's own: the home is still working on it. The
 * home counts per computer across connections, so after a redial its status
 * answer says how many calls from an earlier connection it is still working
 * on (`earlierCalls`), and this side leaves that many places empty.
 *
 * @module services/core/session-relay/wire-clients/call-lanes
 */
import { AGENT_COMPUTER_MAX_INFLIGHT_CALLS } from '@dorkos/shared/wire/limits';

/** One connection's calls in flight and waiting. */
export class CallLanes {
  private inFlight = 0;
  private earlier = 0;
  private closed = false;
  private readonly waiting: Array<(go: boolean) => void> = [];

  /** How many calls are in flight on this connection. */
  get size(): number {
    return this.inFlight;
  }

  /** How many calls wait for a place. */
  get queued(): number {
    return this.waiting.length;
  }

  /**
   * Take a place now, if one is free and nobody waits for one.
   *
   * @returns Whether a place is held.
   */
  take(): boolean {
    if (this.closed || this.waiting.length > 0 || !this.free()) return false;
    this.inFlight += 1;
    return true;
  }

  /**
   * Wait for a place, after every call that asked before.
   *
   * @returns `true` once a place is held; `false` when the connection ended first.
   */
  acquire(): Promise<boolean> {
    if (this.take()) return Promise.resolve(true);
    if (this.closed) return Promise.resolve(false);
    return new Promise((resolve) => this.waiting.push(resolve));
  }

  /** A call was answered: its place is free. */
  release(): void {
    this.inFlight = Math.max(0, this.inFlight - 1);
    this.pump();
  }

  /**
   * The home's count of this computer's calls from earlier connections it is
   * still working on, from its status answer.
   *
   * @param count - The count.
   */
  setEarlier(count: number): void {
    this.earlier = Math.max(0, Math.min(AGENT_COMPUTER_MAX_INFLIGHT_CALLS, count));
    this.pump();
  }

  /** The connection ended: every waiting call is told so. */
  closeAll(): void {
    this.closed = true;
    this.inFlight = 0;
    for (const resolve of this.waiting.splice(0)) resolve(false);
  }

  private free(): boolean {
    return this.inFlight + this.earlier < AGENT_COMPUTER_MAX_INFLIGHT_CALLS;
  }

  private pump(): void {
    while (this.waiting.length > 0 && this.free()) {
      this.inFlight += 1;
      this.waiting.shift()!(true);
    }
  }
}
