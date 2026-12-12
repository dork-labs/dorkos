/**
 * Ending the runs a crash left behind — and ONLY those (DOR-1482).
 *
 * ## The mistake this replaces
 *
 * `start()` used to call `markRunningAsFailed()`, a bare UPDATE of every row in
 * the table that said `running`, on every boot of every process. ADR-285's whole
 * premise is that N processes share one `dorkHome` and therefore one database —
 * the cockpit on :4242, a dev server on :6242, the desktop app — so the second
 * process to boot marked the FIRST process's live runs failed. The damage was
 * not cosmetic: the terminal-status guard then refused the real `completed`
 * write when that run finished, so the true outcome was discarded, and the
 * terminal hook fired a `task_run_failed` broadcast plus an inbox notification
 * for a run that was working perfectly, which the escalation ladder can carry as
 * far as somebody's phone.
 *
 * ## The rule
 *
 * A `running` row does not say which process owns it, so "orphaned by a crash"
 * and "in flight somewhere else" are not directly distinguishable. Rather than
 * guess, the sweep acts only where ownership is IMPLIED by something already
 * true. A row is failed when:
 *
 * 1. **This process holds no leader lock at all.** Single-process installs and
 *    tests: nothing else could have written the row, so every unfinished run is
 *    this process's own from before the restart.
 * 2. **The run is `scheduled` and this process is the leader.** Only the leader
 *    creates scheduled runs (`dispatch()` returns early for a follower), and
 *    leadership is exclusive — so a scheduled run still marked running was
 *    started by a leader that no longer exists.
 * 3. **The run has outlived its task's own `maxRuntime`, plus the longest wait
 *    to start (`RUN_START_WAIT_MS`, DOR-4576), by the lock's stale margin.**
 *    Whatever process owns such a run would have aborted it at the deadline
 *    (`runDeadline`'s hard cap in `executeRunDirect`, the dispatch budget on the
 *    relay path). Past it, no live process can still be running it. Measured
 *    in awake time, as those deadlines are (DOR-3286): this is the rule a
 *    follower promoted after a closed lid applies, and the owner of a run the
 *    computer slept through is still inside its limit on wake. Sleep before
 *    this process started is not seen, so a sweep at boot still counts it;
 *    that can only end a run later than its owner would, never earlier.
 *
 * Everything else is left exactly as it is: a manual run with no deadline,
 * started by a process that may well still be alive and working on it. That is
 * the deliberate residual — a manual run orphaned by a crash on a machine that
 * runs several DorkOS processes keeps saying `running` until a person cancels
 * it. Left that way on purpose: a stale row somebody can clear is a smaller
 * harm than a live run reported as failed, and closing it properly needs the run
 * row to record which process owns it, which is a schema change and an ADR, not
 * a bug fix.
 *
 * A follower sweeps nothing at all. It is not entitled to fire, and it is not
 * entitled to end other processes' work either.
 *
 * ## Runs the run record ends are never swept
 *
 * A task's run whose turn started through the turn port has a run in the run
 * record, which knows its owner: a lease that ran out is a process that is
 * gone. The record ends such a task run itself, with its turn's ending, when it
 * retires, decides or cancels that run (spec `turns-survive-restarts` §7.3,
 * step 6; DOR-5496), and that ending is the one that tells. So the sweep leaves
 * alone every run the record still owes its ending ({@link TaskTurns.owesEnding}),
 * whoever leads, and one writer ends each run. That closes the residual above
 * for those runs too: a manual run a crash orphaned ends once its turn's lease
 * runs out. A run the relay carried names the same source (DOR-5508), so the
 * record ends it too. The sweep is left the runs the record does not hold: one
 * whose turn never reached the port, and one whose turn ended before the crash
 * and whose own ending was never written.
 *
 * ## Runs this process is executing are never swept, by any rule
 *
 * The rules above reason about a run's PROBABLE owner. For one set of runs
 * there is no need to reason: the ones this process is running itself, which it
 * holds in {@link RunAccounting}. That matters because the sweep is not only a
 * boot-time thing — a follower promoted when the leader dies sweeps at the
 * moment of promotion, and by then it may well be executing runs of its own.
 * A process that stalls past the lock's stale TTL (a closed laptop is enough)
 * has its lock stolen and can be promoted again minutes later, and rule 2 would
 * then fail its OWN live scheduled run: written failed while its
 * `AbortController` is still held, its real completion refused by the terminal
 * guard, and a `task_run_failed` raised about work that is still going.
 *
 * @module services/tasks/crash-recovery
 */
import { getAwakeClock, type AwakeClock } from '@dorkos/shared/awake-clock';
import type { TaskStore } from './task-store.js';
import { SCHEDULER_LOCK_STALE_TTL_MS, type LeaderLock } from './scheduler-lock.js';
import { RUN_START_WAIT_MS } from './timing/wake-settle.js';
import type { RunAccounting } from './run-accounting.js';
import type { TaskTurns } from './execution/task-turns.js';
import { createTaggedLogger } from '../../lib/logger.js';

const logger = createTaggedLogger('Tasks');

/** What one sweep did, for the caller to log. */
interface InterruptedRunSweep {
  /** Runs marked failed. */
  swept: number;
  /**
   * Unfinished runs deliberately left alone, because nothing proves this
   * process is entitled to end them.
   */
  left: number;
}

/**
 * Mark the runs a crash left behind as failed, under the rule this module
 * documents.
 *
 * @param store - The task store to read candidates from and write outcomes to.
 * @param leaderLock - This process's leader lock, or null when it has none
 *   (single-process and test setups, where this process is always the leader).
 * @param liveHere - Runs this process is executing right now; never swept,
 *   whatever the rules below would otherwise say about them.
 * @param clock - Sees the computer sleep, so rule 3 counts awake time.
 * @param turns - Answers which runs the run record still owes their ending; never swept.
 * @returns How many runs were ended and how many were left alone.
 * @internal Exported for testing.
 */
export function sweepInterruptedRuns(
  store: TaskStore,
  leaderLock: LeaderLock | null,
  liveHere: ReadonlySet<string> = new Set(),
  clock: AwakeClock = getAwakeClock(),
  turns: Pick<TaskTurns, 'owesEnding'> = {}
): InterruptedRunSweep {
  // A follower ends nothing. Its own runs, if any, are covered by rule 3 on the
  // leader's next boot or by its own boot once it is promoted.
  if (leaderLock && !leaderLock.isLeaderNow) {
    return { swept: 0, left: store.getRunningRuns().length };
  }

  // Whatever else is true below, a run THIS process is executing is not an
  // orphan — see the note above about promotion.
  // Nor one the run record ends itself, with its turn's ending (see above).
  const running = store
    .getRunningRuns()
    .filter((run) => !liveHere.has(run.id) && turns.owesEnding?.(run.id) !== true);
  if (running.length === 0) return { swept: 0, left: 0 };

  // Rule 1: nobody else can own these rows.
  if (!leaderLock) {
    return { swept: store.markRunsInterrupted(running.map((run) => run.id)), left: 0 };
  }

  const now = clock.now();
  const doomed: string[] = [];
  for (const run of running) {
    // Rule 2: only a leader writes a scheduled run, and this process is the
    // leader now — so whoever wrote this one is gone.
    if (run.trigger === 'scheduled') {
      doomed.push(run.id);
      continue;
    }

    // Rule 3: past its own deadline plus the margin in which a dead leader is
    // still believed alive, no process can still be executing it.
    const maxRuntime = store.getTask(run.scheduleId)?.maxRuntime;
    if (!maxRuntime) continue;
    // A row with no readable start cannot be shown to be past anything, so it
    // is left alone rather than guessed at.
    if (!run.startedAt) continue;
    const startedAt = Date.parse(run.startedAt);
    if (Number.isNaN(startedAt)) continue;
    // Its limit counts only once its turn starts, after up to that long in line (DOR-4576).
    const deadline = maxRuntime + RUN_START_WAIT_MS + SCHEDULER_LOCK_STALE_TTL_MS;
    // Awake time only, as its owner counts it (DOR-3286): a run the computer
    // slept through is not past a deadline its owner has not reached.
    const awakeFor = now - startedAt - clock.sleptSince(startedAt);
    if (awakeFor > deadline) doomed.push(run.id);
  }

  return {
    swept: doomed.length > 0 ? store.markRunsInterrupted(doomed) : 0,
    left: running.length - doomed.length,
  };
}

/**
 * Run {@link sweepInterruptedRuns} for a scheduler and log what it did.
 *
 * @param store - The task store.
 * @param leaderLock - The scheduler's leader lock, or null when it has none.
 * @param runs - The runs the scheduler is accountable for; never swept.
 * @param clock - Sees the computer sleep, so rule 3 counts awake time.
 * @param turns - Answers which runs the run record still owes their ending.
 */
export function endInterruptedRuns(
  store: TaskStore,
  leaderLock: LeaderLock | null,
  runs: Pick<RunAccounting, 'heldRunIds'>,
  clock: AwakeClock,
  turns?: Pick<TaskTurns, 'owesEnding'>
): void {
  const { swept, left } = sweepInterruptedRuns(store, leaderLock, runs.heldRunIds(), clock, turns);
  if (swept > 0) logger.info(`marked ${swept} interrupted run(s) as failed`);
  if (left > 0) {
    logger.debug(
      `left ${left} unfinished run(s) alone — this process cannot show they were interrupted`
    );
  }
}
