/**
 * How many of a schedule's runs have failed since its last good one, for the one
 * notice a failing streak raises (DOR-3123). Refused runs are left out: they are
 * told about by a rule of their own (DOR-4545), so one that told nobody must not
 * make the failure after it look like old news. A run the computer's sleep broke
 * is left out too, as schedule health leaves it out (DOR-3286).
 *
 * @module services/tasks/history/failed-streak
 */
import { isSleptDuringRunError } from '@dorkos/shared/schedule-notice-copy';
import type { TaskStore } from '../task-store.js';

/** The most runs read; retention keeps far fewer. */
const MAX_RUNS = 1000;

/**
 * Count one schedule's failed runs back to its last completed one.
 *
 * @param store - The task store.
 * @param scheduleId - The schedule.
 */
export function failedStreakOf(store: Pick<TaskStore, 'listRuns'>, scheduleId: string): number {
  let streak = 0;
  for (const run of store.listRuns({ taskId: scheduleId, limit: MAX_RUNS })) {
    if (run.status === 'completed') break;
    if (run.status === 'failed' && !isSleptDuringRunError(run.error)) streak += 1;
  }
  return streak;
}
