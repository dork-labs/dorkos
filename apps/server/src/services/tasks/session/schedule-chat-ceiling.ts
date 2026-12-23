/**
 * The level a scheduled run's chat was set to, for a watcher's wake into it
 * (spec `one-wake-and-watchers` §4.6, O14; Security's ruling): the wake runs
 * no looser than the mode of the schedule that ran there, on top of the ask
 * stop the computer face adds. The wake store cannot read the tasks domain,
 * so startup hands this read to the `wake_chat` handler.
 *
 * @module services/tasks/session/schedule-chat-ceiling
 */
import { eq } from 'drizzle-orm';
import { pulseRuns, pulseSchedules, type Db } from '@dorkos/db';
import type { TurnPermissionLevel } from '@dorkos/shared/agent-runtime';
import { levelOfMode, stricterLevel } from '@dorkos/shared/permission-semantics';
import { capabilitiesForTaskRuntime } from '../scheduled-run-power.js';

/**
 * The strictest level of every schedule that ever ran in a chat, found by the
 * chat's id (`pulse_runs.session_id` to `pulse_schedules.id`), never by a name.
 * Each mode is read in the vocabulary of the runtime its run resolved to, else
 * the schedule's own runtime, else the default: the declared modes the tasks
 * domain reads everywhere (`capabilitiesForTaskRuntime`). A chat no schedule
 * ran in, a schedule since deleted, a runtime that is not registered or a mode
 * it does not declare adds nothing.
 *
 * @param db - The machine store.
 * @param sessionId - The chat a watcher's wake is for.
 * @returns The level, or `undefined` when no schedule's mode can be read.
 */
export function scheduleCeilingOfChat(db: Db, sessionId: string): TurnPermissionLevel | undefined {
  const rows = db
    .select({
      mode: pulseSchedules.permissionMode,
      scheduleRuntime: pulseSchedules.runtime,
      runRuntime: pulseRuns.resolvedRuntime,
    })
    .from(pulseRuns)
    .innerJoin(pulseSchedules, eq(pulseRuns.scheduleId, pulseSchedules.id))
    .where(eq(pulseRuns.sessionId, sessionId))
    .all();
  let ceiling: TurnPermissionLevel | undefined;
  for (const row of rows) {
    const declared = capabilitiesForTaskRuntime(
      row.runRuntime ?? row.scheduleRuntime
    )?.permissionModes;
    const level = declared?.supported ? levelOfMode(declared, row.mode) : undefined;
    if (level) ceiling = ceiling ? stricterLevel(ceiling, level) : level;
  }
  return ceiling;
}
