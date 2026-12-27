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

/** Told each pause and resume, to tell the computer the agent is placed on (W19); none, nothing. */
let remotePauseHook: ((agentId: string, paused: boolean) => void) | undefined;

/**
 * Hand in what tells another computer of a pause or a resume (step W19), or
 * clear it. Startup sets it where this server is a home.
 *
 * @param hook - Told the agent and whether it is paused now, after this computer was told.
 */
export function setRemotePauseHook(
  hook: ((agentId: string, paused: boolean) => void) | undefined
): void {
  remotePauseHook = hook;
}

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
      // The stop requests are written first, then this computer is told, then the agent's own (W19).
      pauseOnComputer: async (pause) => {
        const result = await pauseOnComputer(pause);
        // A resume that came meanwhile has told the other computer already.
        if (pauses.isPaused(pause.agentId)) remotePauseHook?.(pause.agentId, true);
        return result;
      },
      resumeOnComputer: (agentId) => {
        getRunRecord()?.computer()?.resume?.(agentId);
        remotePauseHook?.(agentId, false);
      },
      runRecord: getRunRecord,
    },
  });
  pauses.setTaskRunStopper(
    async (agentId) => (await scheduler()?.cancelRunsForAgent(agentId)) ?? 0
  );
  initAgentPause(pauses);
  return pauses;
}
