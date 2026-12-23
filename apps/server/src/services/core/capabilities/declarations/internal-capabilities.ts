/**
 * Internal capabilities: registry entries with no MCP, CLI or HTTP surface that
 * a tool reaches only as an inner call through the tools port (spec
 * `computer-side-starts-alone` §5.11). They are gated and audited like any
 * call, left out of the catalog, and their handlers refuse any call that did
 * not come through the port's sub-call door (`context.subCallOf`), so
 * `dorkos call` and the generic HTTP invoke route cannot reach them either.
 *
 * @module services/core/capabilities/declarations/internal-capabilities
 */
import { TOOLS_PORT_INNER_TOOLS } from '@dorkos/shared/tools-port';

/**
 * Every internal capability's id: the closed, frozen list in `@dorkos/shared/tools-port`
 * (Security, §5.11), the same one the tools port's sub-call door may reach.
 */
export const INTERNAL_CAPABILITY_IDS: readonly string[] = TOOLS_PORT_INNER_TOOLS;

/**
 * Whether a capability id is an internal one.
 *
 * @param id - The capability id.
 */
export function isInternalCapability(id: string): boolean {
  return INTERNAL_CAPABILITY_IDS.includes(id);
}
