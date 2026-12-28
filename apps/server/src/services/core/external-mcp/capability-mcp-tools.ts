/**
 * Register registry capabilities as tools on an HTTP `McpServer`
 * (spec `capability-registry`, task 2.2).
 *
 * This is the `@modelcontextprotocol/sdk`-specific half of the MCP projection —
 * a thin walk over {@link capabilitiesForMcpServer} that replaces the former
 * hand-written descriptor loops (`registerOperatorTools`,
 * `registerMarketplaceTools`). All the transport-neutral work (server
 * selection, full input-object projection, annotation derivation, invoke + envelope
 * re-wrap) lives in `core/capabilities/mcp-projection.ts`; this module only maps
 * it onto `server.registerTool()`.
 *
 * @module services/core/external-mcp/capability-mcp-tools
 */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { McpServerId } from '@dorkos/shared/capabilities';

import type { CapabilityInvocationContext, CapabilityRegistry } from '../capabilities/index.js';
import {
  capabilitiesForMcpServer,
  capabilityMcpInputObject,
  deriveMcpAnnotations,
  invokeCapabilityAsMcpResult,
} from '../capabilities/mcp-projection.js';
import { abortSignalOf } from '../capabilities/index.js';

/**
 * Register every registry capability advertised on the given MCP server against
 * an existing `McpServer` instance.
 *
 * Each tool's `annotations` (read/write/destructive/open-world hints) are
 * derived from the capability's tier + per-tool overrides, its input schema is
 * projected as a full strict object, and its handler runs the capability
 * through the registry and re-wraps the plain result into the MCP envelope.
 *
 * @param server - The `McpServer` instance to register tools against.
 * @param registry - The composed capability registry.
 * @param transport - Which server's tool surface to project (defaults to
 *   `external`).
 * @param context - Optional request-scoped context. HTTP servers are rebuilt per
 *   request, so this carries the calling agent's resolved identity and every
 *   tool handler registered here invokes under it.
 * @param hiddenToolNames - Tools the caller is not shown because their
 *   permission resolves to Blocked (spec `agent-permissions` D15). Left out of
 *   the list only; the gate refuses a Blocked call whatever the list says.
 *   A seat-bound caller's chat reads ride `context.seatScope` into the registry's gate.
 */
export function registerCapabilitiesAsMcpTools(
  server: McpServer,
  registry: CapabilityRegistry,
  transport: McpServerId = 'external',
  context?: CapabilityInvocationContext,
  hiddenToolNames: ReadonlySet<string> = new Set()
): void {
  for (const capability of capabilitiesForMcpServer(registry, transport)) {
    const mcp = capability.surfaces.mcp;
    if (!mcp || hiddenToolNames.has(mcp.toolName)) continue;
    server.registerTool(
      mcp.toolName,
      {
        description: capability.description,
        inputSchema: capabilityMcpInputObject(capability, context),
        annotations: deriveMcpAnnotations(capability),
        // A tool whose result is exact lists it, as its hand form did (C9a).
        ...(mcp.structuredOutput ? { outputSchema: capability.output } : {}),
      },
      async (args: Record<string, unknown>, extra: unknown) =>
        invokeCapabilityAsMcpResult(
          registry,
          capability.id,
          args,
          { ...context, mcpServer: transport },
          undefined,
          abortSignalOf(extra)
        )
    );
  }
}
