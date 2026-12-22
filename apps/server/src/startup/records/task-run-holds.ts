/**
 * Whether a scheduled run's words may hold outside words (fewer-asks §6): the run record keeps each
 * ended turn's marks (`turn_runs.frozen_marks`), so a run is judged by every turn its chat ran up to
 * the run's end. Its own turns count, and so do earlier ones, since a sticky schedule's next run
 * still has what an earlier run read in its context. What the chat did later (a person's own clean
 * message) never clears it. Handed to the tasks reads by the boot, which may import every domain.
 *
 * Unknown is not clean: a run with no chat, one still running, one whose window holds no turn of
 * its own, a turn with no frozen marks, a chat older than its first recorded turn or with no record
 * of when it was made, and a record that cannot be read all hold.
 *
 * @module startup/records/task-run-holds
 */
import type { TurnMarks } from '../../services/core/turn-power/turn-marks.js';
import { marksHold } from '../../services/core/turn-power/turn-marks.js';
import { getRunRecord } from '../../services/runs/index.js';
import { chatCreatedAt } from '../../services/core/turn-power/continuation-hold.js';

/**
 * How long before its row's start a run's first turn may be recorded (Security's Should): the turn
 * record can be written before the run row's start time, and a marked first turn must never drop
 * out of the window. A turn of the run before that lands in it too, which only marks more.
 */
const EARLY_TURN_MS = 5 * 60_000;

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
  const { sessionId } = run;
  const from = Date.parse(run.startedAt ?? '') - EARLY_TURN_MS;
  const to = Date.parse(run.finishedAt ?? '');
  if (!sessionId || Number.isNaN(from) || Number.isNaN(to)) return true;
  try {
    const store = getRunRecord()?.store;
    if (!store) return true;
    // Every turn of the chat up to the run's end: a sticky run's context still holds what an
    // earlier run read. The run's own window must hold at least one of them.
    const turns = store.listForChat(sessionId).filter((turn) => {
      const at = Date.parse(turn.createdAt);
      return Number.isNaN(at) || at <= to;
    });
    const own = turns.filter((turn) => Date.parse(turn.createdAt) >= from);
    if (own.length === 0) return true;
    // A chat older than its first recorded turn ran turns nobody recorded (an older sticky
    // schedule's chat, from before the run record): what those read is unknown, so it holds.
    const made = Date.parse(chatCreatedAt(sessionId) ?? '');
    const firstTurn = Date.parse(turns[0]!.createdAt);
    if (Number.isNaN(made) || Number.isNaN(firstTurn) || made < firstTurn - EARLY_TURN_MS) {
      return true;
    }
    return turns.some((turn) => {
      const frozen = store.frozen.of(turn.id)?.frozenMarks;
      return !frozen || marksHold(JSON.parse(frozen) as TurnMarks);
    });
  } catch {
    return true;
  }
}
