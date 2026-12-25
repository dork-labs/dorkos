/**
 * Builds the one {@link AgentPauseService} at startup (spec `audit-trail` PR5),
 * kept out of `index.ts` so the composition root only names it.
 *
 * Built before any runtime registers, so the hold at the runtime seam sees a
 * pause that outlived a restart from the first turn on.
 *
 * @module services/mesh/pause/wire-agent-pause
 */
import type { Db } from '@dorkos/db';
import { runtimeRegistry } from '../../core/runtime-registry.js';
import { eventFanOut } from '../../core/event-fan-out.js';
import type { TaskSchedulerService } from '../../tasks/task-scheduler-service.js';
import { getRunRecord, pauseOnComputer, recordStopRequest } from '../../runs/index.js';
import { AgentPauseService, initAgentPause } from './agent-pause.js';

/**
 * Every runtime a pause asks to end the agent's chats: this computer's, and
 * each forwarding runtime, which ends a chat on another computer by
 * `sessions.end` (W16).
 */
function pauseRuntimes() {
  return [...runtimeRegistry.listRuntimes(), ...runtimeRegistry.listForwardingRuntimes()];
}

/**
 * Build, register and return the pause service.
 *
 * @param db - The consolidated database, which holds the pauses in force.
 * @param scheduler - The task scheduler once it exists; pausing an agent stops
 *   the runs it already has going.
 */
export function wireAgentPause(
  db: Db,
  scheduler: () => Pick<TaskSchedulerService, 'cancelRunsForAgent'> | null
): AgentPauseService {
  const pauses = new AgentPauseService({
    db,
    // Read when a pause lands, so every runtime registered by then ends the
    // agent's sessions from its own records; a chat on another computer through
    // its forwarding runtime, by `sessions.end` (W16).
    runtimes: pauseRuntimes,
    onChange: () =>
      eventFanOut.broadcast('agent_pauses_changed', { changedAt: new Date().toISOString() }),
    // Handed in here, so turn code that reaches the pause service never imports the run record.
    turnStops: {
      recordStopRequest,
      pauseOnComputer,
      resumeOnComputer: (agentId) => getRunRecord()?.computer()?.resume?.(agentId),
      runRecord: getRunRecord,
    },
  });
  pauses.setTaskRunStopper(
    async (agentId) => (await scheduler()?.cancelRunsForAgent(agentId)) ?? 0
  );
  initAgentPause(pauses);
  return pauses;
}
