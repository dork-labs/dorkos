/**
 * The agent registry's doors on `/api/mesh/*` as one capability domain
 * (DOR-4978, ADR 261123-170830): the reads, open to agents with another
 * agent's private fields left out (`mesh-read-capabilities.ts`), and a
 * person's changes (`mesh-write-capabilities.ts`).
 *
 * Two routes stay by hand for now (`routes/mesh.ts`): `PATCH
 * /api/mesh/agents/:id`, which holds a credits change for "Confirm it's you",
 * and the heartbeat, which a network sign-in may send on purpose.
 *
 * @module services/mesh/doors/mesh-capabilities
 */
import type { CapabilityDomain } from '../../core/capabilities/index.js';
import { meshOf } from './mesh-capability-deps.js';
import { MESH_READ_CAPABILITIES } from './mesh-read-capabilities.js';
import { MESH_WRITE_CAPABILITIES } from './mesh-write-capabilities.js';

/** The agent registry's doors; on every server whose mesh started. */
export const meshDomain: CapabilityDomain = {
  name: 'mesh',
  assertDeps: meshOf,
  capabilities: [...MESH_READ_CAPABILITIES, ...MESH_WRITE_CAPABILITIES],
};
