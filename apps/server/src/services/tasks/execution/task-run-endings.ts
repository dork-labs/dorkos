/**
 * How a task's run reads when its turn's run ended with nothing reading it
 * (spec `turns-survive-restarts` §7.3, steps 4 to 6; DOR-5496): a run the port
 * never started, and a turn a restart cut, whose scheduler died with the boot
 * that read it. The run record hands such a run back through the scheduler's
 * word source (`WordSource.ended`), and the task's run ends here with the
 * run's ending, once.
 *
 * **Told once.** Within the age bound the task's run ends through
 * `TaskStore.updateRun`, whose terminal consumers are how a schedule tells:
 * its run history, its "run finished" notice and its agent's beat. They hear
 * only a write that moved the run out of `running`, and only once it
 * committed, so a second hand-back writes and tells nothing. Past the bound
 * the ending is written quietly (`markRunsInterrupted`) and nothing wakes.
 *
 * @module services/tasks/execution/task-run-endings
 */
import { RUN_LINE } from '@dorkos/shared/schedule-notice-copy';
import type { TaskRunAccountMove } from '@dorkos/shared/types';
import {
  ACCOUNT_WAIT_ENDED,
  ACCOUNT_WAIT_SUPERSEDED,
  MAIN_SIGN_IN_KEPT_LINE,
} from '@dorkos/shared/turn-account';
import { formatShortLocalTime } from '../../core/usage/account-ranking.js';
import type { AccountMove, RunEndingDetail, TurnRun } from '../../runs/index.js';
import type { RunEndingFields } from '../history/update-run-row.js';
import type { TaskStore } from '../task-store.js';

/** The run row's sentence for each reason the port gives a run that never started. */
const NOT_STARTED: Readonly<Record<string, string>> = {
  start_lost: 'The run did not start: DorkOS restarted before it began.',
  expired: 'The run did not start: it waited too long for a free slot.',
  start_failed: 'The run did not start: DorkOS could not hand it to the agent.',
  agent_paused: 'The run did not start: its agent is paused.',
  chat_left_behind: 'The run did not start: its agent moved, but its chat stays where it was.',
  desk_not_own: 'The run did not start: its folder belongs to another agent.',
  invalid_agent_path: 'The run did not start: its agent is not registered.',
  account_not_allowed: 'The run did not start: its account may not work in this project.',
  unknown_runtime: 'The run did not start: its runtime is not available here.',
  runtime_mismatch: 'The run did not start: its runtime is not available here.',
};

/**
 * The line a run skipped for want of an account with room shows in its task's history.
 *
 * @internal Exported for testing.
 */
export const NO_ACCOUNT_ROOM_LINE = 'Skipped: no account had room.';

/**
 * Whether a run the port never started was skipped, not failed: it waited for
 * an account with room until its bound, or its task fired again (DOR-5190).
 *
 * @param run - The cancelled run.
 */
function skippedStart(run: Pick<TurnRun, 'endingDetail'>): boolean {
  const why = run.endingDetail.cancelledBecause;
  return why === ACCOUNT_WAIT_ENDED || why === ACCOUNT_WAIT_SUPERSEDED;
}

/** A task's run that never started and was skipped: its history shows it skipped, not failed. */
export class TaskRunSkippedError extends Error {}

/**
 * How a task's turn reads a run the port never started: skipped, or the
 * sentence it failed with.
 *
 * @param run - The cancelled run.
 */
export function notStartedReading(run: Pick<TurnRun, 'endingDetail'>): Error {
  return skippedStart(run)
    ? new TaskRunSkippedError(notStartedLine(run))
    : new Error(notStartedLine(run));
}

/**
 * Why a run the port never started did not start, in a sentence for the run row.
 *
 * @param run - The cancelled run; `endingDetail.cancelledBecause` says why.
 */
function notStartedLine(run: Pick<TurnRun, 'endingDetail'>): string {
  const why = run.endingDetail.cancelledBecause;
  if (skippedStart(run)) {
    return run.endingDetail.mainSignInKept
      ? `Skipped. ${MAIN_SIGN_IN_KEPT_LINE}`
      : NO_ACCOUNT_ROOM_LINE;
  }
  if (why === 'account_pinned' && run.endingDetail.account) {
    return pinnedLine(run.endingDetail.account);
  }
  return (why && NOT_STARTED[why]) ?? 'The run did not start.';
}

/**
 * The sentence a task pinned to its account fails with when that account
 * cannot take it (DOR-5097): the account, why, and the pin.
 */
function pinnedLine(account: NonNullable<RunEndingDetail['account']>): string {
  const until = account.until ? formatShortLocalTime(account.until) : null;
  const why =
    account.why === 'signed-out'
      ? `${account.name} is signed out.`
      : until
        ? `${account.name} is out of usage until ${until}.`
        : `${account.name} is out of usage.`;
  return `${why} This task runs only on ${account.name}.`;
}

/**
 * A move admission made, as the task's run row records it (DOR-5190).
 *
 * @param move - The move.
 */
export function taskRunAccountMove(move: AccountMove): TaskRunAccountMove {
  return { from: move.from, to: move.to, reason: move.why === 'out' ? 'limited' : move.why };
}

/**
 * The status and line a task's run ends with, from its turn's run: a start
 * that was lost, a turn a restart cut, or a turn whose `turn_end` was seen
 * before the restart, with the ending it reported.
 *
 * @param run - The turn's run, `cancelled` or `ended`.
 */
function taskRunEndingOf(run: TurnRun): RunEndingFields {
  if (run.status === 'cancelled') {
    return { status: skippedStart(run) ? 'skipped' : 'failed', error: notStartedLine(run) };
  }
  switch (run.ending) {
    case 'completed':
      return { status: 'completed', error: null };
    case 'stopped':
      return { status: 'cancelled', error: 'Run cancelled' };
    case 'failed':
    case 'limited':
    case 'refused':
      return {
        status: 'failed',
        error: run.endingDetail.refusal ?? `The run’s turn ended early (${run.ending}).`,
      };
    default:
      // `process_died` or `shutdown`: the notice reads this opening back as
      // "DorkOS restarted during the run" (DOR-4121).
      return { status: 'failed', error: RUN_LINE.serverRestart };
  }
}

/**
 * End a task's run with its turn's run's ending, if it is still running.
 *
 * @param store - The task store.
 * @param taskRunId - The task's run (`pulse_runs.id`).
 * @param run - The turn's run, `cancelled` or `ended`.
 * @param told - False past the age bound: written quietly, nothing wakes.
 */
export function endTaskRun(
  store: Pick<TaskStore, 'updateRun' | 'markRunsInterrupted'>,
  taskRunId: string,
  run: TurnRun,
  told: boolean
): void {
  const ending = taskRunEndingOf(run);
  if (!told) {
    store.markRunsInterrupted([taskRunId], ending);
    return;
  }
  store.updateRun(taskRunId, {
    status: ending.status,
    finishedAt: new Date().toISOString(),
    ...(ending.error !== null ? { error: ending.error } : {}),
  });
}
