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
 * @module services/tasks/history/run-read-marks
 */

/**
 * Where an answer says its words came from: the key `DORKOS_TOOL_READS` reads
 * (`core/capabilities/dorkos-tool-reads.ts`, `READ_MARK`), registered so this domain needs no import.
 */
const READ_MARK = Symbol.for('dorkos.readMark');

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
 * @param tool - The tool that read them, for the mark's source.
 * @returns The same answer, tagged.
 */
export function withRunReadMark<T extends object>(
  answer: T,
  runs: readonly RunTimes[],
  holds: ((run: RunTimes) => boolean) | undefined,
  tool: string
): T {
  if (!holds) return answer;
  let anyHolds: boolean;
  try {
    anyHolds = runs.some((run) => holds(run));
  } catch {
    anyHolds = true;
  }
  Object.defineProperty(answer, READ_MARK, {
    value: anyHolds ? { kind: 'dorkos-tool', tool } : null,
    enumerable: false,
  });
  return answer;
}
