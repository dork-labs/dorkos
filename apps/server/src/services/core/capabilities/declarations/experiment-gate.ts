/**
 * A capability behind an experiment (`http.experiment`, DOR-4978 "mount gap 5"):
 * while that switch in Settings → Advanced → Experiments is off, the path does
 * not exist. Both HTTP doors, the capability's own path and
 * `POST /api/capabilities/{id}/invoke`, answer the `/api` 404 before anything
 * else, the input included, as a hand route's experiment middleware did
 * (`routes/capability-prechecks.ts` reads the switch on every call).
 *
 * - **A closed list.** `HTTP_EXPERIMENTS` (`@dorkos/shared/capabilities`) names
 *   the switches a capability may be gated on, and compose refuses a name off
 *   it ({@link assertExperiment}), so a typo cannot leave a route open or shut
 *   for good. A test pins each entry to the server's experiments list.
 * - **HTTP only.** The gate runs at the HTTP doors, so a capability behind one
 *   may not declare an MCP surface: a tool list is built once, not per call.
 *
 * @module services/core/capabilities/declarations/experiment-gate
 */
import { HTTP_EXPERIMENTS } from '@dorkos/shared/capabilities';
import type { CapabilityDefinition } from '../capability-definition.js';

const KNOWN = new Set<string>(HTTP_EXPERIMENTS);

/**
 * What the OpenAPI document says the 404 means, for an experiment's path.
 *
 * @param experiment - The experiment's Settings path.
 */
export function experimentOffDescription(experiment: string): string {
  return `\`not_found\`: the \`${experiment}\` experiment is off`;
}

/**
 * Refuse an `http.experiment` off the closed list, or one on a capability
 * with an MCP surface.
 *
 * @param capability - The capability being composed.
 * @throws Naming the capability and what is wrong.
 */
export function assertExperiment(capability: Pick<CapabilityDefinition, 'id' | 'surfaces'>): void {
  const experiment = capability.surfaces.http?.experiment;
  if (experiment === undefined) return;
  if (!KNOWN.has(experiment)) {
    throw new Error(
      `Capability registry: "${capability.id}" is behind "${experiment}", which is not an experiment.`
    );
  }
  if (capability.surfaces.mcp !== undefined) {
    throw new Error(
      `Capability registry: "${capability.id}" is behind an experiment, which only the HTTP doors check, so it has no MCP surface.`
    );
  }
}
