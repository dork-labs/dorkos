/**
 * Per-agent identity: minted tokens, resolution, and Activity attribution
 * (spec `agent-trust` §3.1).
 *
 * @module services/core/agent-identity
 */
export {
  AgentIdentityService,
  agentTokenDigestPrefix,
  initAgentIdentityService,
  getAgentIdentityService,
  resetAgentIdentityService,
  TOKEN_ABSOLUTE_TTL_MS,
  TOKEN_IDLE_TTL_MS,
  type AgentIdentity,
  type MintAgentTokenInput,
} from './agent-identity-service.js';
export {
  ensureInSessionAgentIdentity,
  createInSessionContextResolver,
  AGENT_TOKEN_ENV_VAR,
} from './agent-token-env.js';
/**
 * The token resolver itself, for the agent-token env tests.
 *
 * @internal Exported for testing.
 */
export { resolveAgentTokenEnv } from './agent-token-env.js';
/**
 * The home registry setter, for the tests that stand up an agent home.
 *
 * @internal Exported for testing.
 */
export { setAgentHomeRegistry } from './agent-home.js';
export {
  resolveAgentHome,
  canonicalDir,
  homeOf,
  turnAgentOf,
  readHomeManifest,
  assertOwnDesk,
  assertNobodysDesk,
  isInsideRoomsDir,
  deskBindingFor,
  DeskNotOwnError,
  type AgentHome,
  type AgentHomeRegistry,
  type DeskBinding,
  type HomeResolution,
  type HomeVia,
} from './agent-home.js';
export { mayRunGitHere } from './may-run-git.js';
export { createCapabilityAttributionObserver } from './capability-attribution.js';
export { createCapabilityGateAuditObserver } from './capability-gate-audit.js';
export { createAgentIdentityUnregisterCascade } from './unregister-cascade.js';
