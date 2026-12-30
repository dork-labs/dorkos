/**
 * What a teammate's turn on another computer cost, counted on its home against
 * the space it came from (`teammate-turn-cost.ts`). A Mac's own turns are
 * counted as their events pass; a remote turn's never pass here, so it is
 * counted from the run record:
 *
 * - **When its run ends**, whoever ends it: its computer's own word, a lost
 *   contact, or the decision about a run its computer's restart left.
 * - **When its usage comes after that**, as it does for a turn its runtime
 *   opened by itself, what was counted is replaced by what it really cost.
 *
 * Both are read back from the record once it is saved, never inside the write,
 * so a write that is undone and sent again counts once. If DorkOS stops between
 * the save and the count, that turn is not counted. Neither count throws: the
 * record is saved by then, and the runs counted after it still are.
 *
 * @module startup/computers/remote-turn-cost
 */
import type { RunFact } from '@dorkos/shared/turn-port';
import { countRemoteTeammateTurn } from '../../services/core/turn-power/teammate-turn-cost.js';
import { logger } from '../../lib/logger.js';
import { getRunRecord } from '../../services/runs/index.js';
import { runMarksOf } from '../../services/runs/remote-runs/run-bounds.js';
import type { TurnRun } from '../../services/runs/run-store.js';

type RunRecord = NonNullable<ReturnType<typeof getRunRecord>>;
type Usage = ReturnType<RunRecord['usage']['get']>;

/**
 * What an ended run costs: `undefined` when a model answered and no cost was
 * told, which counts at the estimate, as on a Mac. One refused or failed with
 * no sign a model answered costs nothing.
 */
function costOf({ ending }: TurnRun, usage: Usage): number | undefined {
  if (usage?.costUsd !== undefined) return usage.costUsd;
  const answered =
    usage !== undefined &&
    ((usage.inputTokens ?? 0) > 0 || (usage.outputTokens ?? 0) > 0 || usage.toolCalls > 0);
  return (ending === 'refused' || ending === 'failed') && !answered ? 0 : undefined;
}

/** A run that is over and carries a teammate's mark, with those teammates. */
function endedForTeammate(record: RunRecord, runId: string) {
  const run = record.store.get(runId);
  if (run?.status !== 'ended' && run?.status !== 'settled') return undefined;
  const teammates = runMarksOf(record.store.frozen, runId)?.teammate;
  return teammates && { run, teammates };
}

/** Count one run; one that can't be read or counted is logged. */
function counting(runId: string, count: (record: RunRecord) => void): void {
  try {
    const record = getRunRecord();
    if (record) count(record);
  } catch (error) {
    logger.warn('[remote-turn-cost] Could not count a teammate turn', {
      runId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * Count a remote run that just ended. One that never started a turn has no end
 * and is not counted.
 *
 * @param runId - The run.
 */
export function countRemoteTurn(runId: string): void {
  counting(runId, (record) => {
    const ended = endedForTeammate(record, runId);
    if (!ended) return;
    countRemoteTeammateTurn(ended.teammates, costOf(ended.run, record.usage.get(runId)));
  });
}

/**
 * Count what a computer's fact says, once the home saved it for the first time.
 *
 * @param fact - The fact.
 */
export function countRemoteFact(fact: RunFact): void {
  if (fact.kind !== 'ended' && fact.kind !== 'usage') return;
  counting(fact.runId, (record) => {
    const ended = endedForTeammate(record, fact.runId);
    if (!ended) return;
    const { run, teammates } = ended;
    if (fact.kind === 'usage') {
      const [cost, before] = [costOf(run, record.usage.get(run.id)), costOf(run, undefined)];
      if (cost !== before && run.endedAt)
        countRemoteTeammateTurn(teammates, cost, { costUsd: before, at: run.endedAt });
      return;
    }
    // An end for a run already over is kept as late: that run was counted then.
    if (!run.endingDetail.late?.some((one) => one.kind === 'ended')) countRemoteTurn(run.id);
  });
}
