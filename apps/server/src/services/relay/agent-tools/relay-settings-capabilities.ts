/**
 * The four chat-connection tools as capabilities (spec
 * `computer-side-starts-alone` §5.1, C9b): `relay_list_adapters`,
 * `relay_enable_adapter`, `relay_disable_adapter` and `relay_reload_adapters`
 * left the hand gate and Claude Code's folder, and the registry now gates them
 * on both MCP servers.
 *
 * What a person or an agent sees does not change:
 *
 * - **Names, words and inputs.** Each keeps its MCP tool name, description and
 *   input; an unknown argument is still dropped, and the search hint still
 *   comes from the description.
 * - **The gate.** Each is gated by its old tool name (`gateActionId`), so a
 *   stored setting, an approval, the card, `HUB_OWNED_ACTIONS` and the audit
 *   name keep that id. Tiers, areas and card fields are the hand table's rows.
 * - **Tokenless access.** `relay_list_adapters` needs the local token on the
 *   login-off `/mcp` server (`GUARDED_READ_ONLY_TOOL_NAMES`).
 * - **The escalator.** Turning a connection back on asks a person as its own
 *   action, now through `relay_enable_adapter`'s `escalate` field rather than
 *   the name registry (C8), which goes.
 * - **Where they run.** Only while the chat-connection manager runs
 *   (`requires: ['chat-connections']`): off, or on a hub or an agent computer,
 *   they are listed nowhere and a call answers one named refusal, as Claude
 *   Code's session left them out before.
 * - **Who is offered them.** Claude Code's in-session server and the external
 *   `/mcp` server; the loopback listener hides them from Codex, OpenCode and
 *   Doe ({@link RELAY_SETTINGS_TOOL_NAMES}) until C12f.
 *
 * @module services/relay/agent-tools/relay-settings-capabilities
 */
import { z } from 'zod';
import {
  CapabilityToolError,
  defineCapability,
  unwrapMcpEnvelope,
  type CapabilityDeps,
  type CapabilityDomain,
} from '../../core/capabilities/capability-definition.js';
import {
  adapterToolDefinitions,
  DISABLE_ADAPTER_DESCRIPTION,
  DISABLE_ADAPTER_INPUT,
  ENABLE_ADAPTER_DESCRIPTION,
  ENABLE_ADAPTER_INPUT,
  escalateEnableAdapter,
  LIST_ADAPTERS_DESCRIPTION,
  RELOAD_ADAPTERS_DESCRIPTION,
} from './adapter-tools.js';

/** The four tools' MCP names, which the loopback listener hides until C12f. */
export const RELAY_SETTINGS_TOOL_NAMES = [
  'relay_list_adapters',
  'relay_enable_adapter',
  'relay_disable_adapter',
  'relay_reload_adapters',
] as const;

/** What a call answers when the registry was composed without the tool deps. */
const NOTHING_WIRED = 'The DorkOS tools are still starting on this server.';

/**
 * Run one tool's handler for one call and hand back its plain payload, or throw
 * its refusal as a {@link CapabilityToolError} so the wire envelope is the same.
 *
 * @param deps - The registry's dependency bag.
 * @param name - The tool's MCP name.
 * @param input - The parsed input, which the registry noted any escalated grant on.
 */
async function runTool(
  deps: CapabilityDeps,
  name: (typeof RELAY_SETTINGS_TOOL_NAMES)[number],
  input: unknown
): Promise<unknown> {
  const tools = deps.operatorDeps;
  if (!tools) throw new CapabilityToolError({ error: NOTHING_WIRED });
  const tool = adapterToolDefinitions(tools).find((t) => t.name === name);
  if (!tool) throw new Error(`No chat-connection tool named ${name}.`);
  return unwrapMcpEnvelope(await tool.handler(input as never));
}

/** The MCP surface every moved tool shares: its old name, both servers, its old input rules. */
function surfaceOf(
  toolName: (typeof RELAY_SETTINGS_TOOL_NAMES)[number],
  annotations: { idempotentHint: boolean; openWorldHint?: boolean }
) {
  return {
    toolName,
    servers: ['in-session' as const, 'external' as const],
    unknownArguments: 'drop' as const,
    searchHintFrom: 'description' as const,
    annotations,
  };
}

/**
 * What the card shows for a call that names one connection: its id, as `connection`.
 *
 * @param input - The parsed input.
 */
function connectionView(input: unknown): Record<string, unknown> {
  return { connection: (input as { id?: unknown }).id };
}

/** The service all four need: the chat-connection manager. */
const CHAT_CONNECTIONS = ['chat-connections'] as const;

/** The chat-connection tools agents call, on the in-session and external MCP servers. */
export const relaySettingsAgentToolsDomain: CapabilityDomain = {
  name: 'relay',
  capabilities: [
    defineCapability({
      id: 'relay.list_adapters',
      gateActionId: 'relay_list_adapters',
      title: 'List chat connections',
      description: LIST_ADAPTERS_DESCRIPTION,
      tier: 'observe',
      area: 'connections',
      auditAction: 'mcp.relay_list_adapters',
      requires: CHAT_CONNECTIONS,
      input: z.object({}),
      output: z.unknown(),
      // Needs the local token on the login-off `/mcp` server (`GUARDED_READ_ONLY_TOOL_NAMES`).
      surfaces: { mcp: surfaceOf('relay_list_adapters', { idempotentHint: true }) },
      invoke: (deps, input) => runTool(deps, 'relay_list_adapters', input),
    }),
    defineCapability({
      id: 'relay.enable_adapter',
      gateActionId: 'relay_enable_adapter',
      title: 'Turn a chat connection on',
      description: ENABLE_ADAPTER_DESCRIPTION,
      tier: 'act',
      area: 'connections',
      // The card names the connection's id as `connection`, not as a bare `id`
      // (the capability conformance rule for an opaque id; the hand row showed `id`).
      approvalView: connectionView,
      approvalDisplayFields: ['connection'],
      auditAction: 'mcp.relay_enable_adapter',
      requires: CHAT_CONNECTIONS,
      input: z.object(ENABLE_ADAPTER_INPUT),
      output: z.unknown(),
      surfaces: {
        mcp: surfaceOf('relay_enable_adapter', { idempotentHint: true, openWorldHint: true }),
      },
      escalate: (deps, call) => escalateEnableAdapter(deps.operatorDeps, call),
      invoke: (deps, input) => runTool(deps, 'relay_enable_adapter', input),
    }),
    defineCapability({
      id: 'relay.disable_adapter',
      gateActionId: 'relay_disable_adapter',
      title: 'Turn a chat connection off',
      description: DISABLE_ADAPTER_DESCRIPTION,
      tier: 'act',
      area: 'connections',
      approvalView: connectionView,
      approvalDisplayFields: ['connection'],
      auditAction: 'mcp.relay_disable_adapter',
      requires: CHAT_CONNECTIONS,
      input: z.object(DISABLE_ADAPTER_INPUT),
      output: z.unknown(),
      surfaces: { mcp: surfaceOf('relay_disable_adapter', { idempotentHint: true }) },
      invoke: (deps, input) => runTool(deps, 'relay_disable_adapter', input),
    }),
    defineCapability({
      id: 'relay.reload_adapters',
      gateActionId: 'relay_reload_adapters',
      title: 'Reload chat connections',
      description: RELOAD_ADAPTERS_DESCRIPTION,
      tier: 'act',
      area: 'connections',
      // The card says it reaches every connection (conformance wants a field; the call takes none).
      approvalView: () => ({ connections: 'every chat connection' }),
      approvalDisplayFields: ['connections'],
      auditAction: 'mcp.relay_reload_adapters',
      requires: CHAT_CONNECTIONS,
      input: z.object({}),
      output: z.unknown(),
      surfaces: {
        mcp: surfaceOf('relay_reload_adapters', { idempotentHint: true, openWorldHint: true }),
      },
      invoke: (deps, input) => runTool(deps, 'relay_reload_adapters', input),
    }),
  ],
};
