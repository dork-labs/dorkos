/**
 * Puts `relay_list_endpoints` on the external `/mcp` server. Agents message each other with the chat tools,
 * which are in-session only (spec `spin-off-chats` §7).
 *
 * The names, descriptions, and input schemas are NOT written here: they come from
 * `getRelayTools`, the same definitions the in-session server uses — via {@link registerFromDefinitions}.
 * Only the external-only additions live here — see that module for why (DOR-499).
 *
 * `relay_notify_user` is deliberately absent from {@link RELAY_EXTERNAL_CONFIGS}:
 * `getRelayTools` returns it alongside the other relay tools, but it has no entry
 * here, so `registerFromDefinitions` skips it and it never reaches `/mcp`.
 *
 * @module services/core/external-mcp/relay-tools
 */
import type { ToolRegistrar } from '../mcp-tool-gate.js';
import type { AgentToolDeps } from '../agent-tool-kit/agent-tool-kit.js';
import type { SenderIdentity } from '../../runtimes/claude-code/mcp-tools/relay-helpers.js';
import { getRelayTools } from '../../runtimes/claude-code/mcp-tools/relay-tools.js';
import { ToolAnnotationPresets } from '../mcp-tool-metadata.js';
import { registerFromDefinitions, type ExternalToolConfigs } from './register-from-definitions.js';

const A = ToolAnnotationPresets;

/** The external-only additions for the one hand-registered `relay_*` tool on this server. */
const RELAY_EXTERNAL_CONFIGS: ExternalToolConfigs = {
  relay_list_endpoints: { annotations: A.readOnlyLocal },
};

/**
 * Register the external `relay_list_endpoints` tool against `registrar`; the
 * chat-connection and trace tools are capabilities (C9b).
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
  registerFromDefinitions(registrar, getRelayTools(deps, identity), RELAY_EXTERNAL_CONFIGS);
}
