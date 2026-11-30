/**
 * What the `mesh_*` tools reach in other domains, handed in through
 * `AgentToolDeps.meshReach` rather than imported (spec
 * `computer-side-starts-alone` §5.1, C9b), as the tasks, core and relay tools'
 * reach is.
 *
 * Imported, these would have raised pairs on the services import boundary;
 * handed in, `mesh/agent-tools/` imports no other domain by value. Boot fills
 * it (`startup/agent-tool-reach/mesh-tool-reach.ts`). Unwired, a tool that
 * needs one of these refuses rather than answering without it.
 *
 * Types only: every field is the helper's own signature.
 *
 * @module services/mesh/agent-tools/mesh-tool-reach
 */
import type { createScanBrowserWarner } from '../../browser/agent-browser-lint.js';
import type { notifyAgentCreated } from '../../core/agent-created-hook.js';
import type { currentCreatorAccountId } from '../../heartbeats/reports-to.js';
import type { installedFromOutside } from '../../marketplace/installed-metadata.js';

/** The helpers the mesh tools call in other domains. */
export interface MeshToolReach {
  /** Warns when a folder a scan finds holds a browser server outside DorkOS's guard. */
  createScanBrowserWarner: typeof createScanBrowserWarner;
  /** The agent-created seam: a registered agent takes its #team seat. */
  notifyAgentCreated: typeof notifyAgentCreated;
  /** Who is registering, recorded once on a minted agent file. */
  currentCreatorAccountId: typeof currentCreatorAccountId;
  /** Whether an agent was installed from a third-party marketplace package. */
  installedFromOutside: typeof installedFromOutside;
}

/** What a tool answers when nothing was wired for it to reach. */
export const MESH_UNWIRED = 'The agent directory tools have nothing wired to reach.';
