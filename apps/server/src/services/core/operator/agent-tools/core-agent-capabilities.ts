/**
 * The four core tools as capabilities (spec `computer-side-starts-alone` §5.1,
 * C9b): `ping`, `get_server_info`, `get_session_count` and `get_agent` left the
 * hand gate and Claude Code's folder, and the registry now gates them on both
 * MCP servers, as C9a did the tasks tools.
 *
 * What a person or an agent sees does not change:
 *
 * - **Names, words and inputs.** Each keeps its MCP tool name, description and
 *   input; an unknown argument is still dropped (`unknownArguments: 'drop'`),
 *   and the search hint still comes from the description.
 * - **The gate.** Each is gated by its old tool name (`gateActionId`), so a
 *   stored setting, the settings row and the audit name keep that id. All four
 *   read, with no area a person can switch off (`always on`), as their hand
 *   rows said (`mcp-tool-tiers.ts`, where they were).
 * - **Tokenless access.** Each keeps the tokenless access it had on the
 *   login-off `/mcp` server, now by its own declaration (`readOnlyCarveOut`)
 *   rather than the hand list in `tool-security.ts`.
 * - **Results.** `get_agent` keeps its `outputSchema` and `structuredContent`
 *   on the external server (`structuredOutput`).
 * - **Who is offered them.** Claude Code's in-session server and the external
 *   `/mcp` server, as before; the loopback listener hides them from Codex,
 *   OpenCode and Doe ({@link CORE_AGENT_TOOL_NAMES}) until C12a.
 *
 * @module services/core/operator/agent-tools/core-agent-capabilities
 */
import { z } from 'zod';
import { AgentManifestSchema } from '@dorkos/shared/mesh-schemas';
import {
  CapabilityToolError,
  defineCapability,
  unwrapMcpEnvelope,
  type CapabilityDeps,
  type CapabilityDomain,
} from '../../capabilities/capability-definition.js';
import {
  AGENT_SCOPE_INPUT,
  GET_AGENT_DESCRIPTION,
  getCoreTools,
  PING_DESCRIPTION,
  SERVER_INFO_DESCRIPTION,
  SERVER_INFO_INPUT,
  SESSION_COUNT_DESCRIPTION,
} from './core-tools.js';

/** The four tools' MCP names, which the loopback listener hides until C12a. */
export const CORE_AGENT_TOOL_NAMES = [
  'ping',
  'get_server_info',
  'get_session_count',
  'get_agent',
] as const;

/** What a core tool answers when the registry was composed without the tool deps. */
const NOTHING_WIRED = 'The DorkOS tools are still starting on this server.';

/**
 * Run one tool's handler for one call and hand back its plain payload, or throw
 * its refusal as a {@link CapabilityToolError} so the wire envelope is the same.
 *
 * @param deps - The registry's dependency bag.
 * @param name - The tool's MCP name.
 * @param input - The parsed input.
 */
async function runTool(
  deps: CapabilityDeps,
  name: (typeof CORE_AGENT_TOOL_NAMES)[number],
  input: unknown
): Promise<unknown> {
  const tools = deps.operatorDeps;
  if (!tools) throw new CapabilityToolError({ error: NOTHING_WIRED });
  const tool = getCoreTools(tools).find((t) => t.name === name);
  if (!tool) throw new Error(`No core tool named ${name}.`);
  return unwrapMcpEnvelope(await tool.handler(input as never));
}

/** The MCP surface every moved tool shares: its old name, both servers, its old input rules. */
function surfaceOf(toolName: (typeof CORE_AGENT_TOOL_NAMES)[number]) {
  return {
    toolName,
    servers: ['in-session' as const, 'external' as const],
    unknownArguments: 'drop' as const,
    searchHintFrom: 'description' as const,
    // Each read keeps the tokenless access its hand-listed name had (`tool-security.ts`).
    readOnlyCarveOut: true,
    annotations: { idempotentHint: true },
  };
}

/** No area a person can switch off, as each hand row said. */
const ALWAYS_ON = 'always on';

/** `get_agent`'s result, which the external server lists as its `outputSchema`. */
const GET_AGENT_OUTPUT = z.object({
  agent: AgentManifestSchema.nullable(),
  message: z.string().optional(),
});

/** The core tools agents call, on the in-session and external MCP servers. */
export const coreAgentToolsDomain: CapabilityDomain = {
  name: 'operator',
  capabilities: [
    defineCapability({
      id: 'operator.ping_server',
      gateActionId: 'ping',
      title: 'Check that DorkOS is answering',
      description: PING_DESCRIPTION,
      tier: 'observe',
      area: null,
      areaNote: ALWAYS_ON,
      auditAction: 'mcp.ping',
      input: z.object({}),
      output: z.unknown(),
      surfaces: { mcp: surfaceOf('ping') },
      invoke: (deps, input) => runTool(deps, 'ping', input),
    }),
    defineCapability({
      id: 'operator.get_server_info',
      gateActionId: 'get_server_info',
      title: 'Read server information',
      description: SERVER_INFO_DESCRIPTION,
      tier: 'observe',
      area: null,
      areaNote: ALWAYS_ON,
      auditAction: 'mcp.get_server_info',
      input: z.object(SERVER_INFO_INPUT),
      output: z.unknown(),
      surfaces: { mcp: surfaceOf('get_server_info') },
      invoke: (deps, input) => runTool(deps, 'get_server_info', input),
    }),
    defineCapability({
      id: 'operator.count_agent_chats',
      gateActionId: 'get_session_count',
      title: "Count an agent's chats",
      description: SESSION_COUNT_DESCRIPTION,
      tier: 'observe',
      area: null,
      areaNote: ALWAYS_ON,
      auditAction: 'mcp.get_session_count',
      input: z.object(AGENT_SCOPE_INPUT),
      output: z.unknown(),
      surfaces: { mcp: surfaceOf('get_session_count') },
      invoke: (deps, input) => runTool(deps, 'get_session_count', input),
    }),
    defineCapability({
      id: 'operator.get_agent',
      gateActionId: 'get_agent',
      title: "Read an agent's setup file",
      description: GET_AGENT_DESCRIPTION,
      tier: 'observe',
      area: null,
      areaNote: ALWAYS_ON,
      auditAction: 'mcp.get_agent',
      input: z.object(AGENT_SCOPE_INPUT),
      output: GET_AGENT_OUTPUT,
      surfaces: { mcp: { ...surfaceOf('get_agent'), structuredOutput: true } },
      invoke: (deps, input) =>
        runTool(deps, 'get_agent', input) as Promise<z.infer<typeof GET_AGENT_OUTPUT>>,
    }),
  ],
};
