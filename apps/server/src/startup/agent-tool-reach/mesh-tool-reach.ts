/**
 * The live helpers the `mesh_*` tools reach in other domains, built where the
 * tool deps are built (`AgentToolDeps.meshReach`, C9b). Boot code may import
 * every domain; `services/mesh/agent-tools/` does not, so it is handed these.
 *
 * Each helper is read from its module at call time, as the tools' own imports
 * were, so a test that spies on one still sees the tools call it.
 *
 * @module startup/agent-tool-reach/mesh-tool-reach
 */
import * as browserLint from '../../services/browser/agent-browser-lint.js';
import * as agentCreated from '../../services/core/agent-created-hook.js';
import * as reportsTo from '../../services/heartbeats/reports-to.js';
import * as installedMetadata from '../../services/marketplace/installed-metadata.js';
import type { MeshToolReach } from '../../services/mesh/agent-tools/mesh-tool-reach.js';

/** The mesh tools' reach, over this process's live services. */
export function createMeshToolReach(): MeshToolReach {
  return {
    createScanBrowserWarner: (...args) => browserLint.createScanBrowserWarner(...args),
    notifyAgentCreated: (agent) => agentCreated.notifyAgentCreated(agent),
    currentCreatorAccountId: () => reportsTo.currentCreatorAccountId(),
    installedFromOutside: (installRoot) => installedMetadata.installedFromOutside(installRoot),
  };
}
