/**
 * The seam C16 fills (spec `computer-side-starts-alone` §7.1, §5.2): what the
 * computer's session step reads from the space side for its permission gate.
 * Kept apart from `computer.ts` so the session step can name it without
 * importing the step functions that call it.
 *
 * @module startup/compose/computer-rules
 */
import type { ServerRefs } from '../server-refs.js';

/**
 * What the session step's permission gate reads from the space side: today's
 * inputs, each read lazily at the moment the gate reads it.
 *
 * C16 replaces what `space.ts` passes in with the rules object the space side
 * builds for each turn (spec §5.2); until then `space.ts` builds this from
 * Mesh and the composed capability registry.
 */
export interface ComputerRulesInputs {
  /** The registered agent whose folder is `agentPath`, or `undefined` for none. */
  agentIdAt(agentPath: string): string | undefined;
  /** The composed capability registry, or `undefined` before it is composed. */
  capabilityRegistry(): ServerRefs['capabilityRegistry'];
}
