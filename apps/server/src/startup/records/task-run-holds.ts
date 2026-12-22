/**
 * Whether a scheduled run's words may hold outside words, read from that run's own turns (fewer-asks
 * §6): the run record keeps each ended turn's marks (`turn_runs.frozen_marks`), so a run's summary
 * is judged by the turns it ran, never by what its chat did later (a sticky schedule's next run, or
 * a person's own clean message in it). Handed to the tasks reads by the boot, which may import
 * every domain.
 *
 * Unknown is not clean: a run with no chat, one still running, one whose window holds no turn, a
 * turn with no frozen marks, and a record that cannot be read all hold.
 *
 * @module startup/records/task-run-holds
 */
import type { TurnMarks } from '../../services/core/turn-power/turn-marks.js';
import { marksHold } from '../../services/core/turn-power/turn-marks.js';
import { getRunRecord } from '../../services/runs/index.js';

/** The part of a run row the check reads. */
export interface TaskRunTimes {
  sessionId?: string | null;
  startedAt?: string | null;
  finishedAt?: string | null;
}

/**
 * Whether the run's own turns may hold outside words.
 *
 * @param run - The run, as its row stores it.
 */
export function taskRunHoldsOutsideText(run: TaskRunTimes): boolean {
  const { sessionId, startedAt, finishedAt } = run;
  if (!sessionId || !startedAt || !finishedAt) return true;
  try {
    const store = getRunRecord()?.store;
    if (!store) return true;
    const turns = store
      .listForChat(sessionId)
      .filter((turn) => turn.createdAt >= startedAt && turn.createdAt <= finishedAt);
    if (turns.length === 0) return true;
    return turns.some((turn) => {
      const frozen = store.frozen.of(turn.id)?.frozenMarks;
      return !frozen || marksHold(JSON.parse(frozen) as TurnMarks);
    });
  } catch {
    return true;
  }
}
