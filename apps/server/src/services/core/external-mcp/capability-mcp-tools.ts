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
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { MCP_CHAT_TOOLS } from '../../../lib/program-reach/chat-doors.js';
import { holdsSeat, type SeatScope } from '../../../lib/program-reach/program-reach.js';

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
 * @param seatScope - Whose seats bound this caller's chat reads (a key with
 *   `own` reach, or a peer): each chat tool answers as §8.7's table says
 *   ({@link seatRefusal}).
 */
export function registerCapabilitiesAsMcpTools(
  server: McpServer,
  registry: CapabilityRegistry,
  transport: McpServerId = 'external',
  context?: CapabilityInvocationContext,
  hiddenToolNames: ReadonlySet<string> = new Set(),
  seatScope?: SeatScope
): void {
  for (const capability of capabilitiesForMcpServer(registry, transport)) {
    const mcp = capability.surfaces.mcp;
    if (!mcp || hiddenToolNames.has(mcp.toolName)) continue;
    server.registerTool(
      mcp.toolName,
      {
        description: capability.description,
        inputSchema: capabilityMcpInputObject(capability),
        annotations: deriveMcpAnnotations(capability),
        // A tool whose result is exact lists it, as its hand form did (C9a).
        ...(mcp.structuredOutput ? { outputSchema: capability.output } : {}),
      },
      async (args: Record<string, unknown>, extra: unknown) =>
        (seatScope && seatRefusal(seatScope, capability.id, args)) ||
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

/** A chat a seat-bound caller may not read answers as one that does not exist. */
const NO_SUCH_CHAT = { error: 'No session with that id could be read.', code: 'NOT_FOUND' };

/** What a person-only chat tool tells a seat-bound caller. */
const PERSON_ONLY = {
  error: 'Only the person can read this. This key reaches its own chats only.',
  code: 'person_only',
};

/**
 * Why a seat-bound caller may not make this call, as the tool's error result,
 * or `undefined` when it may (spec `send-to-an-agent` §8.7, DOR-5325): a
 * seat-checked tool reads only a chat seated under the caller, and a
 * person-only tool refuses. Any other tool is not a chat door.
 *
 * @param scope - Whose seats bound the caller.
 * @param capabilityId - The tool's capability.
 * @param args - The tool's arguments, for the chat it names.
 * @internal Exported for testing.
 */
export function seatRefusal(
  scope: SeatScope,
  capabilityId: string,
  args: Record<string, unknown>
): CallToolResult | undefined {
  const answer = MCP_CHAT_TOOLS[capabilityId];
  if (answer === undefined) return undefined;
  const sessionId = typeof args.sessionId === 'string' ? args.sessionId : undefined;
  if (answer === 'seat' && sessionId !== undefined && holdsSeat(scope, sessionId)) return undefined;
  const payload = answer === 'seat' ? NO_SUCH_CHAT : PERSON_ONLY;
  return { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }], isError: true };
}
