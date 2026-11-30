/**
 * The MCP annotation hints a capability may declare only RAISE what its tier
 * says, never lower it (Security S1, C9b): a `destructiveHint` is `true` or
 * absent. TypeScript allows nothing else; this refuses a declaration that
 * reached compose some other way.
 *
 * @module services/core/capabilities/declarations/annotation-hints
 */
import type { CapabilityDefinition } from '../capability-definition.js';

/**
 * Refuse a hint that would lower what an MCP client is told.
 *
 * @param capability - The capability being composed.
 * @throws When it declares a `destructiveHint` other than `true`.
 */
export function assertRaisedHintsOnly(
  capability: Pick<CapabilityDefinition, 'id' | 'surfaces'>
): void {
  const hint = (capability.surfaces.mcp?.annotations as { destructiveHint?: unknown } | undefined)
    ?.destructiveHint;
  if (hint !== undefined && hint !== true) {
    throw new Error(
      `Capability registry: "${capability.id}" may only raise destructiveHint, never lower it.`
    );
  }
}
