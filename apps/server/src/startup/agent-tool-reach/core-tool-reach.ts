/**
 * The live helpers the core tools reach in other domains, built where the tool
 * deps are built (`AgentToolDeps.coreReach`, C9b). Boot code may import every
 * domain; `services/core/operator/agent-tools/` does not, so it is handed these.
 *
 * Each helper is read from its module at call time, as the tools' own imports
 * were, so a test that spies on one still sees the tools call it.
 *
 * @module startup/agent-tool-reach/core-tool-reach
 */
import * as agentHome from '../../services/core/agent-identity/agent-home.js';
import * as agentCurrent from '../../services/mesh/doors/agent-current-capability.js';
import * as meshReads from '../../services/mesh/doors/mesh-read-capabilities.js';
import type { CoreToolReach } from '../../services/core/operator/agent-tools/core-tool-reach.js';

/** The core tools' reach, over this process's live services. */
export function createCoreToolReach(): CoreToolReach {
  return {
    resolveAgentHome: (...args) => agentHome.resolveAgentHome(...args),
    // `get_agent` reads another agent's file as `agent.current` does: one list, one rule.
    anotherAgentAsks: (...args) => agentCurrent.anotherAgentAsks(...args),
    withoutPrivateToTheAgent: (manifest) => agentCurrent.withoutPrivateToTheAgent(manifest),
    // The `mesh_*` tools read the registry by the same rule as its HTTP reads.
    forReader: (...args) => meshReads.forReader(...args),
    // Loaded on first call, as the tool did: the running read reaches the runtime
    // registry, which must not become a load-time import of the tool deps.
    countBackgroundWorkIn: async (folder) =>
      (
        await import('../../services/session/running-chats/background-work.js')
      ).countBackgroundWorkIn(folder),
  };
}
