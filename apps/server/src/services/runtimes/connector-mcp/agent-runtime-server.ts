/**
 * DorkOS tools on the authenticated runtime listener, through the tools port
 * (spec `computer-side-starts-alone` §5.1, step C10-4).
 */
import { MCP_SERVER_OPTIONS } from '../../core/capabilities/mcp-input/limits.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { ZodObject, ZodType } from 'zod';
import type { ToolsPort, ToolsPortContext, ToolsPortOutcome } from '@dorkos/shared/tools-port';
import type { AgentIdentity } from '../../core/agent-identity/index.js';
import type { ServerPrincipalProof } from '../../core/connections-lease/index.js';
import type { LoopbackCaller } from '../../tools-port/index.js';
import { SERVER_VERSION } from '../../../lib/version.js';

/**
 * The caller facts every call on the runtime listener's agent route carries, and
 * the one its tool list is built for (spec `member-checks` §7.4): the verified
 * agent, its token, and its chat. Codex, OpenCode and Doe all call this route, so a
 * list and a call on it cannot be built from two different sets of facts.
 *
 * @param principal - Turn-bound principal resolved by the loopback listener.
 * @param identity - Active agent identity resolved from the principal's path.
 * @throws When the principal is not a runtime's.
 */
export function agentRuntimeCallerFacts(
  principal: ServerPrincipalProof,
  identity: AgentIdentity
): { identity: AgentIdentity; agentIdentityPresented: true; sessionId: string } {
  if (principal.claims.kind !== 'runtime') {
    throw new Error('Agent runtime tools require a runtime principal.');
  }
  return {
    identity,
    agentIdentityPresented: true,
    sessionId: principal.claims.canonicalSessionId,
  };
}

/**
 * The Zod shapes the MCP SDK registers a listed tool with, so it lists and
 * checks input exactly as it did before the port: the tool's full input object,
 * and its output when its answer is exact. Shapes only, no handler: every call
 * goes through the port.
 */
export interface ToolShapes {
  /** The full input object of a listed tool, or `undefined` for none. */
  input(name: string): ZodObject | undefined;
  /** The output a tool lists when its answer is exact, or `undefined`. */
  output(name: string): ZodType | undefined;
}

/**
 * A port outcome as the MCP answer the agent reads: text (and pictures) for an
 * `ok` answer, with structured content when the tool lists its output; the
 * error text, unchanged, for a failed one. The message is handed on as it is,
 * never parsed (the architect's rule for `tools.call`).
 *
 * @param outcome - What the port answered.
 * @param structured - Whether the tool lists its output.
 * @internal Exported for testing.
 */
export function mcpResultOf(outcome: ToolsPortOutcome, structured: boolean): CallToolResult {
  if (!outcome.ok) {
    return { content: [{ type: 'text', text: outcome.message }], isError: true };
  }
  const { output } = outcome;
  const text = typeof output === 'string' ? output : JSON.stringify(output, null, 2);
  const images = (outcome.images ?? []).map((image) => ({ type: 'image' as const, ...image }));
  const isObject = output !== null && typeof output === 'object' && !Array.isArray(output);
  return {
    content: [...images, { type: 'text', text }],
    ...(structured && isObject ? { structuredContent: output } : {}),
  };
}

/**
 * Build the DorkOS tool server for one authenticated runtime turn.
 *
 * It lists what the port lists for this caller and calls only through the
 * port, which holds the run rule; the registry behind the port keeps the gate,
 * tier, area, audit and invoke order. The listener keeps only its bearer check,
 * rate limit and the caller's hidden set. The verified turn supplies every
 * caller fact; no header or tool argument can select another agent, session, or
 * directory.
 *
 * @param port - The tools port.
 * @param shapes - The Zod shapes each listed tool registers with.
 * @param principal - Turn-bound principal resolved by the loopback listener.
 * @param identity - Active agent identity resolved from the principal's path.
 * @param hiddenTools - What this caller is not shown. `hidden`: every tool it is not
 *   listed, Blocked by permission (spec `agent-permissions` D15) or not yet shown to its
 *   runtime (C12). `runtimeHidden`: only the second kind, which a tool that reaches another by
 *   name refuses; a Blocked tool goes through its gate (W1b). Required, so leaving it out can
 *   never show every tool (security S1).
 * @returns MCP server whose handlers retain the authenticated turn context.
 */
export async function createAgentRuntimeMcpServer(
  port: ToolsPort<LoopbackCaller>,
  shapes: ToolShapes,
  principal: ServerPrincipalProof,
  identity: AgentIdentity,
  hiddenTools: { hidden: ReadonlySet<string>; runtimeHidden: ReadonlySet<string> }
): Promise<McpServer> {
  const claims = principal.claims;
  if (claims.kind !== 'runtime') {
    throw new Error('Agent runtime tools require a runtime principal.');
  }
  const caller: LoopbackCaller = {
    transport: 'loopback',
    principal,
    identity,
    hiddenToolNames: hiddenTools.hidden,
    runtimeHiddenToolNames: hiddenTools.runtimeHidden,
  };
  const ctx: ToolsPortContext = { agentId: claims.agentId, sessionId: claims.canonicalSessionId };

  const server = new McpServer({ name: 'dorkos', version: SERVER_VERSION }, MCP_SERVER_OPTIONS);
  for (const tool of await port.list(ctx, caller)) {
    const input = shapes.input(tool.name);
    if (!input) continue;
    const output = shapes.output(tool.name);
    server.registerTool(
      tool.name,
      {
        description: tool.description,
        inputSchema: input,
        annotations: tool.exposure?.annotations ?? {},
        ...(output ? { outputSchema: output } : {}),
      },
      async (args: Record<string, unknown>, extra: { signal?: AbortSignal }) =>
        mcpResultOf(
          await port.call(
            ctx,
            caller,
            tool.name,
            args,
            extra.signal ?? new AbortController().signal
          ),
          output !== undefined
        )
    );
  }
  return server;
}
