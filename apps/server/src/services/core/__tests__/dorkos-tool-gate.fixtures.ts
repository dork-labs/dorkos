/**
 * The tasks and agent directory tools as `dorkos-tool-gate.test.ts` calls them:
 * each capability through the real registry and its gate, on one MCP server,
 * with the attribution observer boot composes (it writes their `mcp.<name>`
 * audit rows).
 *
 * @module services/core/__tests__/dorkos-tool-gate.fixtures
 */
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { noopLogger } from '@dorkos/shared/logger';
import type { AgentToolDeps } from '../agent-tool-kit/agent-tool-kit.js';
import type { AgentIdentity } from '../agent-identity/agent-identity-service.js';
import { composeRegistry } from '../capabilities/registry.js';
import { invokeCapabilityAsMcpResult } from '../capabilities/mcp-projection.js';
import { createCapabilityAttributionObserver } from '../agent-identity/capability-attribution.js';
import { meshAgentToolsDomain } from '../../mesh/agent-tools/mesh-agent-capabilities.js';
import { tasksAgentToolsDomain } from '../../tasks/agent-tools/task-agent-capabilities.js';

/** Call one tool by its MCP name, as the caller this was built for. */
export type GatedToolCall = (
  name: string,
  args: Record<string, unknown>
) => Promise<CallToolResult>;

/**
 * The tasks and agent directory tools through the registry's gate on one server.
 *
 * @param deps - The test's tool deps.
 * @param mcpServer - Which server the call arrives on.
 * @param identity - The caller, when it presented one.
 */
export function gatedToolCall(
  deps: AgentToolDeps,
  mcpServer: 'in-session' | 'external',
  identity?: AgentIdentity
): GatedToolCall {
  const registry = composeRegistry(
    [tasksAgentToolsDomain, meshAgentToolsDomain],
    { logger: noopLogger, operatorDeps: deps },
    createCapabilityAttributionObserver({ emit() {} } as never)
  );
  const context = { ...(identity ? { identity } : {}), mcpServer };
  return (name, args) => {
    const capability = registry.capabilities.find((cap) => cap.surfaces.mcp?.toolName === name);
    if (!capability) throw new Error(`No tool named ${name} in the fixture registry`);
    return invokeCapabilityAsMcpResult(registry, capability.id, args, context);
  };
}
