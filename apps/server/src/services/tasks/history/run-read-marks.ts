/**
 * The run reads say whether what they hand back may hold outside words (fewer-asks §6): a run's
 * summary and error are its own words, which quote what that run read. A clean run's words are the
 * team's own. Each run is judged by its own turns, as the run record froze their marks
 * (`startup/records/task-run-holds.ts`, handed in by the boot), never by what its chat did later;
 * a run nothing recorded marks. A check that is missing or throws marks.
 *
 * Used by `tasks_get_run_history`, `tasks.view_runs` and `tasks.view_run`, each `answer` in
 * `DORKOS_TOOL_READS`: the registry marks the caller's turn from what the answer says.
 *
 * The reader's own record also takes the saved record of each run's chat, which marks nothing.
 *
 * @module services/tasks/history/run-read-marks
 */
import {
  recordCallerReadChats,
  recordCallerReadWork,
} from '../../core/capabilities/mark-caller-turn.js';

/**
 * Where an answer says its words came from: the key `DORKOS_TOOL_READS` reads
 * (`core/capabilities/dorkos-tool-reads.ts`, `READ_MARK`), registered so its reader needs no import from this domain.
 */
const READ_MARK = Symbol.for('dorkos.readMark');

/** The verified call a read answers. */
type Reader = Parameters<typeof recordCallerReadChats>[0];

/**
 * Add to a reader's record where the words of the schedules it gets back came from: another chat may
 * have written them. It marks nothing.
 *
 * @param caller - The verified call.
 * @param schedules - The schedules handed back.
 */
export function recordSchedulesRead(caller: Reader, schedules: readonly { id: string }[]): void {
  recordCallerReadWork(
    caller,
    'schedule',
    schedules.map((schedule) => schedule.id)
  );
}

/** The part of a run row the check reads: its chat, and when it ran. */
export interface RunTimes {
  sessionId?: string | null;
  startedAt?: string | null;
  finishedAt?: string | null;
}

/**
 * Tag a run read's answer with whether the runs it hands back may hold outside words. With no check
 * the answer stays untagged, which marks.
 *
 * @param answer - What the read hands back.
 * @param runs - The runs in it.
 * @param holds - Whether a run's own turns may hold outside words, or `undefined`.
 * @param read - The tool that read them, for the mark's source, and the verified call.
 * @returns The same answer, tagged.
 */
export function withRunReadMark<T extends object>(
  answer: T,
  runs: readonly RunTimes[],
  holds: ((run: RunTimes) => boolean) | undefined,
  read: { tool: string; caller: Reader }
): T {
  // A run with no chat on its row passes nothing on here: the check below marks for it.
  recordCallerReadChats(
    read.caller,
    runs.flatMap((run) => run.sessionId ?? [])
  );
  if (!holds) return answer;
  let anyHolds: boolean;
  try {
    anyHolds = runs.some((run) => holds(run));
  } catch {
    anyHolds = true;
  }
  Object.defineProperty(answer, READ_MARK, {
    value: anyHolds ? { kind: 'dorkos-tool', tool: read.tool } : null,
    enumerable: false,
  });
  return answer;
}
