/**
 * The pause service as a test builds it: with the run record's own stop
 * writes, exactly as startup hands them in (`wire-agent-pause.ts`), so a
 * test's pause stops a turn the way a real one does.
 */
import { getRunRecord, pauseOnComputer, recordStopRequest } from '../../../runs/index.js';
import { getComputerTurnPort } from '../../../session/turn-port/index.js';
import { AgentPauseService, initAgentPause, type AgentPauseServiceDeps } from '../agent-pause.js';

/** The teardown for {@link installPauseService}. */
export { resetAgentPause } from '../agent-pause.js';

/** A pause service's deps, with the run record's stops optional. */
type PauseServiceOptions = Omit<AgentPauseServiceDeps, 'turnStops'> &
  Partial<Pick<AgentPauseServiceDeps, 'turnStops'>>;

/**
 * Build a pause service on the run record's real stops, unless the test hands
 * in its own `turnStops`.
 *
 * @param deps - The service's deps; `turnStops` defaults to the run record's.
 */
export function createPauseService(deps: PauseServiceOptions): AgentPauseService {
  return new AgentPauseService({
    turnStops: {
      recordStopRequest,
      pauseOnComputer,
      // Startup resumes through the installed run record's computer; many tests install
      // none, so here the computer face startup wired is told directly.
      resumeOnComputer: (agentId) => getComputerTurnPort()?.resume?.(agentId),
      runRecord: getRunRecord,
    },
    ...deps,
  });
}

/**
 * Build a pause service as {@link createPauseService} does and register it
 * process-wide, as startup does.
 *
 * @param deps - The service's deps; `turnStops` defaults to the run record's.
 */
export function installPauseService(deps: PauseServiceOptions): AgentPauseService {
  const service = createPauseService(deps);
  initAgentPause(service);
  return service;
}
