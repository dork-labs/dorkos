/**
 * The times this computer stopped an agent's work because its runner lease
 * ended here, kept until its home has heard of them (spec
 * `space-computer-contract` §9, step W18).
 *
 * The home sees such a run only as one whose computer went quiet, so the
 * computer says why: a reason from a closed set, how many chats it stopped,
 * and since when. Only an end the computer decided alone is told: a lapse, a
 * sleep it noticed, or a clock it could not read. A remove was the home's own
 * ask, and a changed or removed pin leaves no home to tell.
 *
 * In memory only, like the leases: a restarted computer has stopped
 * everything, and its home sees the new boot.
 *
 * @module services/core/session-relay/runner-lease/lease-ends
 */
import {
  RUNNER_LEASE_MAX_ENDED_COUNT,
  type RunnerLeaseEnded,
  type RunnerLeaseEndReason,
} from '@dorkos/shared/wire/status';

/** What the home has not heard of yet: one count for each reason. */
export class LeaseEnds {
  private readonly pending = new Map<RunnerLeaseEndReason, RunnerLeaseEnded>();
  /** Raised by {@link LeaseEnds.forget}, so work stopped late is never told to the next home. */
  private home = 0;

  /**
   * Hold the clock.
   *
   * @param now - The wall clock; injectable for tests.
   */
  constructor(private readonly now: () => Date = () => new Date()) {}

  /**
   * A lease ended now: count what that stops, as it stops.
   *
   * @param why - Why it ended.
   * @returns Counts the chats one runtime stopped; none counts nothing.
   */
  counter(why: RunnerLeaseEndReason): (chats: number) => void {
    const { home } = this;
    const since = this.now().toISOString();
    return (chats) => {
      if (chats < 1 || home !== this.home) return;
      const kept = this.pending.get(why);
      this.pending.set(why, {
        why,
        chats: Math.min((kept?.chats ?? 0) + chats, RUNNER_LEASE_MAX_ENDED_COUNT),
        since: kept?.since ?? since,
      });
    };
  }

  /** What to tell the home, one for each reason. */
  untold(): RunnerLeaseEnded[] {
    return [...this.pending.values()];
  }

  /**
   * The home took these: forget them, but for chats stopped since.
   *
   * @param sent - What was told.
   */
  told(sent: readonly RunnerLeaseEnded[]): void {
    for (const { why, chats } of sent) {
      const kept = this.pending.get(why);
      if (!kept) continue;
      if (kept.chats <= chats) this.pending.delete(why);
      else this.pending.set(why, { ...kept, chats: kept.chats - chats });
    }
  }

  /** The pin was removed or names another home: that home is never told of this one's. */
  forget(): void {
    this.home += 1;
    this.pending.clear();
  }
}
