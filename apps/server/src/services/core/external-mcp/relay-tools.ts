/**
 * Puts the `relay_*` tools (endpoint listing, trace and metrics) on
 * the external `/mcp` server. Agents message each other with the chat tools,
 * which are in-session only (spec `spin-off-chats` §7).
 *
 * The names, descriptions, and input schemas are NOT written here: they come from
 * `getRelayTools` and `traceToolDefinitions` — the same
 * definitions the in-session server uses — via {@link registerFromDefinitions}.
 * Only the external-only additions live here — see that module for why (DOR-499).
 *
 * `relay_notify_user` is deliberately absent from {@link RELAY_EXTERNAL_CONFIGS}:
 * `getRelayTools` returns it alongside the other relay tools, but it has no entry
 * here, so `registerFromDefinitions` skips it and it never reaches `/mcp`.
 *
 * @module services/core/external-mcp/relay-tools
 */
import { DeliveryMetricsSchema } from '@dorkos/shared/relay-schemas';
import type { ToolRegistrar } from '../mcp-tool-gate.js';
import type { AgentToolDeps } from '../agent-tool-kit/agent-tool-kit.js';
import type { SenderIdentity } from '../../runtimes/claude-code/mcp-tools/relay-helpers.js';
import { getRelayTools } from '../../runtimes/claude-code/mcp-tools/relay-tools.js';
import { traceToolDefinitions } from '../../runtimes/claude-code/mcp-tools/trace-tools.js';
import { ToolAnnotationPresets } from '../mcp-tool-metadata.js';
import { registerFromDefinitions, type ExternalToolConfigs } from './register-from-definitions.js';

const A = ToolAnnotationPresets;

/** The external-only additions for each `relay_*` tool (7 total). */
const RELAY_EXTERNAL_CONFIGS: ExternalToolConfigs = {
  relay_list_endpoints: { annotations: A.readOnlyLocal },
  relay_get_trace: { annotations: A.readOnlyLocal },
  relay_get_metrics: { annotations: A.readOnlyLocal, outputSchema: DeliveryMetricsSchema },
};

/**
 * Register every external `relay_*` tool (endpoint listing, trace
 * and metrics — 3 tools) against `registrar`; the chat-connection tools are capabilities (C9b).
 *
 * @param registrar - The gated tool registrar from `mcp-server.ts`, which runs each
 *   tool's permission tier before its handler.
 * @param deps - Shared MCP tool dependencies.
 * @param identity - Server-resolved sender identity. `getRelayTools` takes it for
 *   `relay_notify_user`, which this server skips.
 */
export function registerRelayTools(
  registrar: ToolRegistrar,
  deps: AgentToolDeps,
  identity: SenderIdentity
): void {
  const definitions = [...getRelayTools(deps, identity), ...traceToolDefinitions(deps)];
  registerFromDefinitions(registrar, definitions, RELAY_EXTERNAL_CONFIGS);
}
