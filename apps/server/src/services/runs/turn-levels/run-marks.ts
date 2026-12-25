/**
 * Add an outsider mark to a run's stored marks (spec `space-computer-contract`
 * §5.3, step W12, DOR-5291).
 *
 * A computer reports the outsider mark on a tool call (`tools.call.marks`). The
 * home only ever adds it: the run's stored marks gain `outsider: true` and keep
 * every other key, and nothing here can take a mark away. It is the column the
 * run's freeze reads as its starting marks (`run-queries.ts`), so a mark a
 * computer reported reaches the run's frozen marks and survives a restart of
 * the home.
 *
 * @module services/runs/turn-levels/run-marks
 */
import type { RunStore } from '../run-store.js';

/** The run store's query facet that keeps a run's marks. */
type RunMarks = Pick<RunStore, 'frozen'>;

/**
 * Add the outsider mark to a run's marks, through the run store. A run already
 * marked, or one that does not exist, is left as it is.
 *
 * @param store - The run store.
 * @param runId - The run.
 */
export function addOutsiderMark(store: RunMarks, runId: string): void {
  if (store.frozen.addOutsiderMark(runId)) tell(runId);
}

let raised: ((runId: string) => void) | null = null;

/**
 * Install what follows a run's mark: a home's startup signs the run's live
 * rules copy again with it (W17). `null` withdraws it.
 *
 * @param listener - Told the run, once the write that raised it has committed.
 */
export function installRunMarkRaised(listener: ((runId: string) => void) | null): void {
  raised = listener;
}

/** Tell the listener after the current transaction, which is synchronous, has ended. */
function tell(runId: string): void {
  if (raised) queueMicrotask(() => raised?.(runId));
}

/**
 * Whether a run's stored marks carry the outsider mark; `false` for a run that does not exist.
 *
 * @param store - The run store.
 * @param runId - The run.
 */
export function runCarriesOutsiderMark(store: RunMarks, runId: string): boolean {
  const columns = store.frozen.of(runId);
  return columns !== undefined && marksCarryOutsider(columns.startMarks);
}

/**
 * Whether a run's stored marks carry the outsider mark.
 *
 * @param marks - The run's `marks` column, as stored.
 */
function marksCarryOutsider(marks: string | null): boolean {
  if (marks === null) return false;
  try {
    return (JSON.parse(marks) as { outsider?: unknown }).outsider === true;
  } catch {
    // A column that cannot be read counts as marked: more marked, never fewer.
    return true;
  }
}
