/**
 * What a teammate's turn on another computer cost, counted on its home against
 * the space it came from (`teammate-turn-cost.ts`). A Mac's own turns are
 * counted as their events pass; a remote turn's never pass here, so it is
 * counted from the run record, whoever ended it: its computer's own word, a
 * lost contact, a restart, or a message whose outcome nobody can know. When its
 * usage comes after its end, as it does for a turn its runtime opened by
 * itself, what was counted is replaced by what it really cost.
 *
 * The run itself keeps what it was counted at (`RunEndingDetail.counted`),
 * written before the count, so it counts once however often it is heard, and
 * only a count that was made is ever replaced. It is read once the change that
 * ended it is saved. If DorkOS stops before that, it is counted when the run
 * settles; if it stops between that write and the count, it is not counted.
 * Counting never throws: the record is saved by then, and other runs go on.
 *
 * @module startup/computers/remote-turn-cost
 */
import type { RunFact } from '@dorkos/shared/turn-port';
import {
  countRemoteTeammateTurn,
  teammateTurnRooms,
} from '../../services/core/turn-power/teammate-turn-cost.js';
import { logger } from '../../lib/logger.js';
import { getRunRecord } from '../../services/runs/index.js';
import { runMarksOf } from '../../services/runs/remote-runs/run-bounds.js';
import { isRemoteRunOwner } from '../../services/runs/wire-receipts/remote-owner.js';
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

/** Count a run as it stands now, or change what it was counted at. */
function countNow(record: RunRecord, runId: string): void {
  const run = record.store.get(runId);
  if (run?.status !== 'ended' && run?.status !== 'settled') return;
  if (!isRemoteRunOwner(run.ownerEpoch)) return;
  const before = run.endingDetail.counted;
  const cost = costOf(run, record.usage.get(runId));
  if (before && before.costUsd === cost) return;
  // A replaced cost goes to the rooms it was counted against, whatever marks came since.
  const rooms =
    before?.rooms ?? teammateTurnRooms(runMarksOf(record.store.frozen, runId)?.teammate ?? []);
  if (rooms.length === 0) return;
  const counted = {
    rooms,
    at: record.store.stamp(),
    ...(cost !== undefined ? { costUsd: cost } : {}),
  };
  record.store.annotate(runId, { endingDetail: { ...run.endingDetail, counted } });
  countRemoteTeammateTurn(rooms, cost, before && { costUsd: before.costUsd, at: before.at });
}

/**
 * Count a run on another computer that is over and carries a teammate's mark.
 * Any other run, and one already counted at this cost, is left alone. One that
 * never started a turn has no end and is not counted.
 *
 * @param run - The run.
 */
export function countRemoteTurn({ id }: Pick<TurnRun, 'id'>): void {
  try {
    const record = getRunRecord();
    if (record) countNow(record, id);
  } catch (error) {
    logger.warn('[remote-turn-cost] Could not count a teammate turn', {
      runId: id,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * Count again a run whose usage came after its end, once the home saved it.
 *
 * @param fact - The fact its computer sent.
 */
export function countRemoteFact(fact: RunFact): void {
  if (fact.kind === 'usage') countRemoteTurn({ id: fact.runId });
}
