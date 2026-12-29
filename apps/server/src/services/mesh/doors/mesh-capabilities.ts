/**
 * The agent registry's doors on `/api/mesh/*` as one capability domain
 * (DOR-4978, ADR 261123-170830): the reads, open to agents with another
 * agent's private fields left out (`mesh-read-capabilities.ts`), and a
 * person's changes (`mesh-write-capabilities.ts`).
 *
 * An agent's details change through `mesh.update_agent` (`agent-update-capability.ts`), open to
 * agents within its own rules. The heartbeat, which a network sign-in may send on purpose, stays
 * by hand (`routes/mesh.ts`).
 *
 * @module services/mesh/doors/mesh-capabilities
 */
import type { CapabilityDomain } from '../../core/capabilities/index.js';
import { meshUpdateAgentCapability } from './agent-update-capability.js';
import { meshOf } from './mesh-capability-deps.js';
import { MESH_READ_CAPABILITIES } from './mesh-read-capabilities.js';
import { MESH_WRITE_CAPABILITIES } from './mesh-write-capabilities.js';

/** The agent registry's doors; on every server whose mesh started. */
export const meshDomain: CapabilityDomain = {
  name: 'mesh',
  assertDeps: meshOf,
  capabilities: [...MESH_READ_CAPABILITIES, ...MESH_WRITE_CAPABILITIES, meshUpdateAgentCapability],
};
