/**
 * Where a page of task runs starts (DOR-4982): the runs after one in the
 * order `GET /api/tasks/runs` reads them, newest first by `createdAt`, the
 * higher id first on a tie.
 *
 * @module services/tasks/store/run-keyset
 */
import { and, eq, lt, or, type SQL } from 'drizzle-orm';
import { pulseRuns } from '@dorkos/db';

/**
 * The runs after `[createdAt, id]` in newest-first order.
 *
 * @param after - The last run of the page before: its start time and id.
 */
export function runsAfter(after: readonly [createdAt: string, id: string]): SQL {
  const [createdAt, id] = after;
  return or(
    lt(pulseRuns.createdAt, createdAt),
    and(eq(pulseRuns.createdAt, createdAt), lt(pulseRuns.id, id))
  ) as SQL;
}
