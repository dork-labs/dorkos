/**
 * A schedule's refusal problem (DOR-4545): the runs refused a tool since the last
 * one that did its job, kept on the schedule's own row because run history is
 * pruned. A run that completes ends a problem, and so does a message dropped
 * because the schedule was switched off or changed hands, which told nobody. An
 * edit does not, so a schedule cannot be told about again by being changed.
 *
 * @module services/tasks/notices/refusal-problem
 */
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { pulseSchedules, type Db } from '@dorkos/db';

const RefusalProblemSchema = z.object({
  /** The first refused run, which names the problem. */
  id: z.string().min(1),
  /** How many runs have been refused since, that one included. */
  refusals: z.number().int().positive(),
  /** The newest of them. */
  lastRunId: z.string().min(1),
  /** Whether somebody was told: once per problem. */
  told: z.boolean(),
});

/** One schedule's refusal problem. */
export type RefusalProblem = z.infer<typeof RefusalProblemSchema>;

/**
 * The problem a schedule is in, or `undefined` for none. A value nothing can read
 * counts as none, so the next refusal starts one again.
 *
 * @param db - The machine store.
 * @param scheduleId - The schedule.
 */
export function readRefusalProblem(db: Db, scheduleId: string): RefusalProblem | undefined {
  const row = db
    .select({ stored: pulseSchedules.refusalProblem })
    .from(pulseSchedules)
    .where(eq(pulseSchedules.id, scheduleId))
    .get();
  if (!row?.stored) return undefined;
  try {
    return RefusalProblemSchema.safeParse(JSON.parse(row.stored)).data;
  } catch {
    return undefined;
  }
}

/**
 * Save or clear a schedule's problem. It never touches `updatedAt`, which says
 * when somebody last changed the schedule.
 *
 * @param db - The machine store.
 * @param scheduleId - The schedule.
 * @param problem - The problem, or `null` for none.
 */
export function writeRefusalProblem(
  db: Db,
  scheduleId: string,
  problem: RefusalProblem | null
): void {
  db.update(pulseSchedules)
    .set({ refusalProblem: problem && JSON.stringify(problem) })
    .where(eq(pulseSchedules.id, scheduleId))
    .run();
}
