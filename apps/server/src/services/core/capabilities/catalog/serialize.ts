/** A capability as its catalog entry, wire-safe, separate from runtime registry composition. */
import { z } from 'zod';
import type { SerializedCapability } from '@dorkos/shared/capabilities';
import type { CapabilityDefinition } from '../capability-definition.js';

/**
 * A part Zod cannot describe (a `z.custom`, such as a canvas widget's definition, which the
 * OpenAPI document already shows as a bare object) renders as `{}`, any value, instead of throwing,
 * so one such schema cannot take the whole catalog down.
 */
const JSON_SCHEMA_OPTIONS = { unrepresentable: 'any' } as const;

/**
 * Convert one capability to its serializable catalog entry: drop `invoke` and
 * render both Zod schemas as JSON Schema via Zod v4's native conversion.
 *
 * `area` is always present (`null` for an area-less capability), because the
 * declaration on the definition is meant to have exactly one answer everywhere:
 * the gate resolves it, the permissions pages read each area's actions off the
 * live catalog instead of a static list that would drift, and the docs
 * projection reports the same field.
 *
 * `source` is present only for an extension's capability, naming the
 * extension, so every reader of the catalog can say where a tool came from.
 *
 * @param capability - The runtime capability definition.
 * @returns The serialized, wire-safe entry.
 */
export function serializeCapability(capability: CapabilityDefinition): SerializedCapability {
  return {
    id: capability.id,
    title: capability.title,
    description: capability.description,
    tier: capability.tier,
    inputSchema: z.toJSONSchema(capability.input, JSON_SCHEMA_OPTIONS),
    outputSchema: z.toJSONSchema(capability.output, JSON_SCHEMA_OPTIONS),
    surfaces: capability.surfaces,
    area: capability.area,
    // Only a definition the host built for a running extension has a source;
    // a core capability's entry stays exactly as it was (DOR-2685).
    ...(capability.source ? { source: { ...capability.source } } : {}),
  };
}
