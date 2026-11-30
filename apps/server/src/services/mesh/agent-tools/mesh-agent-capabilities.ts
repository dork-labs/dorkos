/**
 * The eight `mesh_*` tools as capabilities (spec `computer-side-starts-alone`
 * §5.1, C9b): `mesh_discover`, `mesh_register`, `mesh_list`, `mesh_deny`,
 * `mesh_unregister`, `mesh_status`, `mesh_inspect` and `mesh_query_topology`
 * left the hand gate and Claude Code's folder, and the registry now gates them
 * on both MCP servers.
 *
 * What a person or an agent sees does not change:
 *
 * - **Names, words and inputs.** Each keeps its MCP tool name, description and
 *   input; an unknown argument is still dropped, and the search hint still
 *   comes from the description. The four reads that listed their exact result
 *   on `/mcp` still do, and answer it as structured content.
 * - **The gate.** Each is gated by its old tool name (`gateActionId`), so a
 *   stored setting, an approval, the card, `HUB_OWNED_ACTIONS`, the
 *   outside-words read and the audit name keep that id. Tiers, the area, card
 *   fields and `mesh_unregister`'s named subject are the hand table's rows.
 * - **Who reads what.** Every read of an agent goes through the registry's own
 *   rule, for the caller the registry verified, so another agent's private
 *   fields stay out and the roster's cursor stays sealed to its reader.
 * - **The local token.** `mesh_list`, `mesh_status`, `mesh_inspect` and
 *   `mesh_query_topology` need the local token on the login-off `/mcp` server
 *   (`GUARDED_READ_ONLY_TOOL_NAMES`).
 * - **Where they run.** Everywhere: Mesh has no switch, so nothing is
 *   required. With no registry (a failed start) each answers that the agent
 *   directory is off, as the external server's copy always did.
 * - **Who is offered them.** Claude Code's in-session server and the external
 *   `/mcp` server; the loopback listener hides them from Codex, OpenCode and
 *   Doe ({@link MESH_AGENT_TOOL_NAMES}) until C12i.
 *
 * @module services/mesh/agent-tools/mesh-agent-capabilities
 */
import { z } from 'zod';
import {
  CapabilityToolError,
  defineCapability,
  unwrapMcpEnvelope,
  type CapabilityDeps,
  type CapabilityDomain,
} from '../../core/capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../../core/capabilities/registry.js';
import type { PageCaller } from '../../../lib/paging/caller-reader-key.js';
import {
  createMeshDenyHandler,
  createMeshDiscoverHandler,
  createMeshInspectHandler,
  createMeshListHandler,
  createMeshQueryTopologyHandler,
  createMeshRegisterHandler,
  createMeshStatusHandler,
  createMeshUnregisterHandler,
} from './mesh-tools.js';
import * as W from './mesh-tool-words.js';

/** The eight tools' MCP names, which the loopback listener hides until C12i. */
export const MESH_AGENT_TOOL_NAMES = [
  'mesh_discover',
  'mesh_register',
  'mesh_list',
  'mesh_deny',
  'mesh_unregister',
  'mesh_status',
  'mesh_inspect',
  'mesh_query_topology',
] as const;

type MeshToolName = (typeof MESH_AGENT_TOOL_NAMES)[number];

/** What a call answers when the registry was composed without the tool deps. */
const NOTHING_WIRED = 'The DorkOS tools are still starting on this server.';

/** Each tool's handler, built for one call and the caller it reads for. */
const HANDLERS: Record<
  MeshToolName,
  (
    deps: NonNullable<CapabilityDeps['operatorDeps']>,
    reader: () => PageCaller
  ) => (input: never) => Promise<{ content: { type: 'text'; text: string }[]; isError?: boolean }>
> = {
  mesh_discover: (deps, reader) => createMeshDiscoverHandler(deps, reader),
  mesh_register: (deps, reader) => createMeshRegisterHandler(deps, reader),
  mesh_list: (deps, reader) => createMeshListHandler(deps, reader),
  mesh_deny: (deps) => createMeshDenyHandler(deps),
  mesh_unregister: (deps) => createMeshUnregisterHandler(deps),
  mesh_status: (deps, reader) => createMeshStatusHandler(deps, reader),
  mesh_inspect: (deps, reader) => createMeshInspectHandler(deps, reader),
  mesh_query_topology: (deps, reader) => createMeshQueryTopologyHandler(deps, reader),
};

/**
 * Run one tool's handler for one call, as the caller the registry verified,
 * and hand back its plain payload, or throw its refusal as a
 * {@link CapabilityToolError} so the wire envelope is the same.
 *
 * @param deps - The registry's dependency bag.
 * @param name - The tool's MCP name.
 * @param input - The parsed input.
 * @param context - Who the registry verified is calling.
 */
async function runTool(
  deps: CapabilityDeps,
  name: MeshToolName,
  input: unknown,
  context: CapabilityHandlerContext
): Promise<unknown> {
  const tools = deps.operatorDeps;
  if (!tools) throw new CapabilityToolError({ error: NOTHING_WIRED });
  const caller: PageCaller = {
    ...(context.identity ? { identity: context.identity } : {}),
    ...(context.agentIdentityPresented ? { agentIdentityPresented: true } : {}),
    ...(context.userId ? { userId: context.userId } : {}),
  };
  const result = await HANDLERS[name](tools, () => caller)(input as never);
  // `mesh_inspect` answers a missing agent as plain text, not JSON, as the hand tool did.
  if (result.isError && !isJson(result.content[0]!.text)) {
    throw new CapabilityToolError({ error: result.content[0]!.text });
  }
  return unwrapMcpEnvelope(result);
}

/** Whether a handler's text is a JSON payload. */
function isJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/** The MCP surface every moved tool shares: its old name, both servers, its old input rules. */
function surfaceOf(toolName: MeshToolName, extra: { structuredOutput?: true } = {}) {
  return {
    toolName,
    servers: ['in-session' as const, 'external' as const],
    unknownArguments: 'drop' as const,
    searchHintFrom: 'description' as const,
    annotations: { idempotentHint: true },
    ...extra,
  };
}

/** A read that lists its exact result on `/mcp`; it needs the local token there. */
const LISTED_READ = { structuredOutput: true } as const;

/** The agent directory tools agents call, on the in-session and external MCP servers. */
export const meshAgentToolsDomain: CapabilityDomain = {
  name: 'mesh',
  capabilities: [
    defineCapability({
      id: 'mesh.discover_agents',
      gateActionId: 'mesh_discover',
      title: 'Scan for agents',
      description: W.DISCOVER_DESCRIPTION,
      // Not `observe`: the scan auto-imports every agent file it walks past.
      tier: 'act',
      area: 'agents',
      approvalDisplayFields: ['roots', 'includeRegistered'],
      auditAction: 'mcp.mesh_discover',
      input: z.object(W.DISCOVER_INPUT),
      output: z.unknown(),
      surfaces: { mcp: surfaceOf('mesh_discover') },
      invoke: (deps, input, context) => runTool(deps, 'mesh_discover', input, context),
    }),
    defineCapability({
      id: 'mesh.register_folder',
      gateActionId: 'mesh_register',
      title: 'Register an agent',
      description: W.REGISTER_DESCRIPTION,
      tier: 'act',
      area: 'agents',
      approvalDisplayFields: ['path', 'name'],
      auditAction: 'mcp.mesh_register',
      input: z.object(W.REGISTER_INPUT),
      output: z.unknown(),
      surfaces: { mcp: surfaceOf('mesh_register') },
      invoke: (deps, input, context) => runTool(deps, 'mesh_register', input, context),
    }),
    defineCapability({
      id: 'mesh.list_roster',
      gateActionId: 'mesh_list',
      title: 'List registered agents',
      description: W.LIST_DESCRIPTION,
      tier: 'observe',
      area: 'agents',
      auditAction: 'mcp.mesh_list',
      input: z.object(W.LIST_INPUT),
      output: W.LIST_OUTPUT,
      surfaces: { mcp: surfaceOf('mesh_list', LISTED_READ) },
      invoke: (deps, input, context) =>
        runTool(deps, 'mesh_list', input, context) as Promise<z.infer<typeof W.LIST_OUTPUT>>,
    }),
    defineCapability({
      id: 'mesh.deny_path',
      gateActionId: 'mesh_deny',
      title: 'Block a path from future scans',
      description: W.DENY_DESCRIPTION,
      tier: 'act',
      area: 'agents',
      approvalDisplayFields: ['path', 'reason'],
      auditAction: 'mcp.mesh_deny',
      input: z.object(W.DENY_INPUT),
      output: z.unknown(),
      surfaces: { mcp: surfaceOf('mesh_deny') },
      invoke: (deps, input, context) => runTool(deps, 'mesh_deny', input, context),
    }),
    defineCapability({
      id: 'mesh.unregister_agent',
      gateActionId: 'mesh_unregister',
      // It deletes the agent's `.dork/agent.json`, tears down its Relay endpoint and turns off
      // its scheduled tasks; the title says "turns off" because the tasks are paused, not removed.
      title: 'Remove an agent and its setup file, and turn off its scheduled tasks',
      description: W.UNREGISTER_DESCRIPTION,
      tier: 'destructive',
      area: 'agents',
      approvalDisplayFields: ['agentId'],
      // Four bare ids on four cards could not be told apart (DOR-1929): the card names the agent.
      approvalSubject: { field: 'agentId', kind: 'agent' },
      auditAction: 'mcp.mesh_unregister',
      input: z.object(W.UNREGISTER_INPUT),
      output: z.unknown(),
      surfaces: { mcp: surfaceOf('mesh_unregister') },
      invoke: (deps, input, context) => runTool(deps, 'mesh_unregister', input, context),
    }),
    defineCapability({
      id: 'mesh.read_status',
      gateActionId: 'mesh_status',
      title: 'Read mesh health',
      description: W.STATUS_DESCRIPTION,
      tier: 'observe',
      area: 'agents',
      auditAction: 'mcp.mesh_status',
      input: z.object({}),
      output: W.STATUS_OUTPUT,
      surfaces: { mcp: surfaceOf('mesh_status', LISTED_READ) },
      invoke: (deps, input, context) =>
        runTool(deps, 'mesh_status', input, context) as Promise<z.infer<typeof W.STATUS_OUTPUT>>,
    }),
    defineCapability({
      id: 'mesh.inspect_agent',
      gateActionId: 'mesh_inspect',
      title: 'Inspect one agent',
      description: W.INSPECT_DESCRIPTION,
      tier: 'observe',
      area: 'agents',
      auditAction: 'mcp.mesh_inspect',
      input: z.object(W.INSPECT_INPUT),
      output: W.INSPECT_OUTPUT,
      surfaces: { mcp: surfaceOf('mesh_inspect', LISTED_READ) },
      invoke: (deps, input, context) =>
        runTool(deps, 'mesh_inspect', input, context) as Promise<z.infer<typeof W.INSPECT_OUTPUT>>,
    }),
    defineCapability({
      id: 'mesh.query_topology',
      gateActionId: 'mesh_query_topology',
      title: 'Read the agent network layout',
      description: W.QUERY_TOPOLOGY_DESCRIPTION,
      tier: 'observe',
      area: 'agents',
      auditAction: 'mcp.mesh_query_topology',
      input: z.object(W.QUERY_TOPOLOGY_INPUT),
      output: W.QUERY_TOPOLOGY_OUTPUT,
      surfaces: { mcp: surfaceOf('mesh_query_topology', LISTED_READ) },
      invoke: (deps, input, context) =>
        runTool(deps, 'mesh_query_topology', input, context) as Promise<
          z.infer<typeof W.QUERY_TOPOLOGY_OUTPUT>
        >,
    }),
  ],
};
