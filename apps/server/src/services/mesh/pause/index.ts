/**
 * Pausing an agent everywhere (spec `audit-trail` PR5): the service and the
 * capabilities. The backstop at the runtime seam is the computer's
 * (`session/turn-port/pause/hold-paused-turns.ts`).
 *
 * @module services/mesh/pause
 */
export {
  AgentPauseService,
  AgentPausedError,
  CannotResumeSelfError,
  PauseAgentNotFoundError,
  agentPause,
  initAgentPause,
  resetAgentPause,
  type AgentPauseServiceDeps,
  type HeldVia,
  type PausedAgentRef,
  type TurnAgentOpts,
} from './agent-pause.js';
export { wireAgentPause } from './wire-agent-pause.js';
export { agentPauseDomain } from './pause-capabilities.js';
