/**
 * What the persona move (`agent.migrate_persona`, `services/mesh/doors/agent-persona-capability.ts`)
 * reads, and the send policy's, composed here so the mesh domain imports neither the agent home nor the
 * folder refusals (DOR-4978, the services import boundary).
 *
 * @module startup/steps/agent-persona-deps
 */
import { validateBoundaryOrDorkHome } from '../../lib/boundary.js';
import {
  homeOf,
  readHomeManifest,
  resolveAgentHome,
} from '../../services/core/agent-identity/index.js';
import { boundaryToolError } from '../../services/core/directory/path-refusal.js';
import type { Db } from '@dorkos/db';
import type { MeshCore } from '@dorkos/mesh';
import type { AgentHomeDeps } from '../../services/mesh/doors/agent-persona-capability.js';
import {
  agentSendPolicyDepsFor,
  type AgentSendPolicyDeps,
} from '../../services/mesh/send-policy/send-policy-capabilities.js';

/**
 * The agent a folder belongs to: its home, through any checkout, inside the
 * folders DorkOS may use, with its manifest. A refused path throws the
 * capability refusal the hand route's answer maps to.
 *
 * @internal Exported for testing; the boot wires it through {@link agentDoorDeps}.
 */
export const agentPersonaDeps: AgentHomeDeps = {
  async agentAt(rawPath) {
    let resolved: string;
    try {
      resolved = await validateBoundaryOrDorkHome(rawPath);
    } catch (err) {
      throw boundaryToolError(err) ?? err;
    }
    const home = homeOf(resolveAgentHome(resolved));
    const manifest = home ? await readHomeManifest(home) : null;
    return home && manifest ? { home, manifest: manifest as Record<string, unknown> } : null;
  },
};

/**
 * The agent doors' deps the boot wires: the persona move's, and the send
 * policy's (DOR-5314), so the composer spreads one object.
 *
 * @param db - The machine store that holds `agent_send_policies`.
 * @param mesh - The agent registry, once it has started.
 */
export function agentDoorDeps(
  db: Db,
  mesh: () => Pick<MeshCore, 'get'> | undefined
): { agentHomeDeps: AgentHomeDeps; agentSendPolicyDeps: AgentSendPolicyDeps } {
  return { agentHomeDeps: agentPersonaDeps, agentSendPolicyDeps: agentSendPolicyDepsFor(db, mesh) };
}
