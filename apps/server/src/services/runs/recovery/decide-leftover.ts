/**
 * The decide step for a run an earlier boot of a computer owned (spec
 * `space-computer-contract` §6.5; step W15; Security's lease sign-off). The
 * computer restarted, so the run is awaiting its computer: nothing is written
 * until the new boot's status no longer lists it as owed, so every fact the
 * earlier boot left for it has arrived, and a fact that arrived meanwhile
 * wins (an `ended` fact already ended it). Then, as step 5 §7.3 step 4 says:
 *
 * - **`starting`**: the computer commits and flushes `started` to its outbox
 *   before its runtime has the words, so no `started` fact means the words
 *   were never handed over. Back in line (transition 8), sent again.
 * - **`started`**: ended `process_died` with `delivery: unknown`, its
 *   recovery decided in the same write.
 * - **`running`**: ended `process_died`; step 5's recovery decides whether it
 *   continues (at most three times per chain, and only for a runtime that
 *   declares it can).
 *
 * Only a run this home sent (a caller or recovery opened it): a run the
 * earlier boot opened by itself is never adopted or rewritten here, and ends
 * with its lease (`lost-contact.ts`).
 *
 * @module services/runs/recovery/decide-leftover
 */
import type { RunStore } from '../run-store.js';

/** What the step decided for one run. */
export type LeftoverDecision = 'back_in_line' | 'ended' | LeftoverStop | 'none';

/** What ends such a run without waiting: a person's stop, or its chat's end. */
export type LeftoverStop = 'stopped' | 'chat_ended';

/**
 * Decide one run of an earlier boot a person stopped, or whose chat ended,
 * without waiting for the facts its computer still owes (W17): both are final.
 * A `starting` run is
 * cancelled, never put back in line; a `started` or `running` one ends
 * `stopped`, its outcome unknown, with its recovery decided, so nothing
 * continues it. A fact that arrives later is kept as a late one, and the run
 * says that facts were still owed (`factsOwed`). Its chat is marked in the same
 * write, since what the turn read may be among them; a chat that cannot be
 * marked leaves the run as it is, by a throw.
 *
 * @param runs - The run record.
 * @param runId - The run.
 * @param owner - The earlier boot's owner; the run must still be its.
 * @param why - What ended it; a stop must be on the run's record.
 * @param markChat - Marks the run's chat as one that may hold outside words.
 */
export function stopLeftoverRun(
  runs: Pick<RunStore, 'transaction' | 'get' | 'move' | 'endTurn' | 'annotate' | 'stamp'>,
  runId: string,
  owner: string,
  why: LeftoverStop,
  markChat?: (sessionId: string) => void
): LeftoverDecision {
  return runs.transaction(() => {
    const run = runs.get(runId);
    if (!run || run.ownerEpoch !== owner) return 'none';
    if (why === 'stopped' && !run.endingDetail.stopRequests?.length) return 'none';
    if (run.status === 'starting') {
      // It may have started all the same: that fact can be among what is owed.
      markChat?.(run.sessionId);
      runs.move(run, 'cancelled', {
        leaseUntil: null,
        endedAt: runs.stamp(),
        endingDetail: { ...run.endingDetail, cancelledBecause: why },
      });
      return why;
    }
    if (run.status !== 'started' && run.status !== 'running') return 'none';
    markChat?.(run.sessionId);
    const detail = { delivery: 'unknown', factsOwed: true } as const;
    runs.endTurn({ ...run, ending: null }, 'stopped', detail);
    runs.annotate(runId, { recoveryDecidedAt: runs.stamp() });
    return why;
  });
}

/**
 * Decide one run of an earlier boot, once nothing is owed for it.
 *
 * @param runs - The run record.
 * @param runId - The run.
 * @param owner - The earlier boot's owner, `host:<hostId>:<bootId>`; the run must still be its.
 */
export function decideLeftoverRun(
  runs: Pick<RunStore, 'transaction' | 'get' | 'move' | 'endTurn' | 'annotate' | 'stamp'>,
  runId: string,
  owner: string
): LeftoverDecision {
  return runs.transaction(() => {
    const run = runs.get(runId);
    if (!run || run.ownerEpoch !== owner || run.openedBy === 'runtime') return 'none';
    if (run.status === 'starting') {
      runs.move(run, 'queued', { ownerEpoch: null, leaseUntil: null, waitReason: null });
      return 'back_in_line';
    }
    if (run.status === 'started') {
      runs.endTurn(run, 'process_died', { delivery: 'unknown' });
      runs.annotate(runId, { recoveryDecidedAt: runs.stamp() });
      return 'ended';
    }
    if (run.status === 'running') {
      runs.endTurn(run, 'process_died', { delivery: 'unknown' });
      return 'ended';
    }
    return 'none';
  });
}
