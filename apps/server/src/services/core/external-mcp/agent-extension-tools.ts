/**
 * Puts `create_agent` on the external `/mcp` server; the extension tools are
 * capabilities (C9b).
 *
 * The name, description and input schema are NOT written here: they come from
 * `getAgentTools`, the same in-session definition the internal `dorkos` server
 * uses, via {@link registerFromDefinitions}. Only the external-only additions
 * live here — see that module for why (DOR-499).
 *
 * @module services/core/external-mcp/agent-extension-tools
 */
import type { ToolRegistrar } from '../mcp-tool-gate.js';
import type { AgentToolDeps } from '../agent-tool-kit/agent-tool-kit.js';
import { getAgentTools } from '../../runtimes/claude-code/mcp-tools/agent-tools.js';
import { ToolAnnotationPresets } from '../mcp-tool-metadata.js';
import { registerFromDefinitions, type ExternalToolConfigs } from './register-from-definitions.js';

const A = ToolAnnotationPresets;

/** The external-only additions for `create_agent`. */
const AGENT_EXTERNAL_CONFIGS: ExternalToolConfigs = {
  create_agent: { annotations: A.mutateCreateLocal },
};

/**
 * Register `create_agent` against `registrar`; the extension tools are capabilities (C9b).
 *
 * @param registrar - The gated tool registrar from `mcp-server.ts`, which runs each
 *   tool's permission tier before its handler.
 * @param deps - Shared MCP tool dependencies.
 */
export function registerAgentAndExtensionTools(
  registrar: ToolRegistrar,
  deps: AgentToolDeps
): void {
  registerFromDefinitions(registrar, getAgentTools(deps), AGENT_EXTERNAL_CONFIGS);
}
