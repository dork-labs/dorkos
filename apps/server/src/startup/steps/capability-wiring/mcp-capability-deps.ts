/**
 * The MCP-server-management domain's deps (spec `mcp-server-management` §5),
 * built for {@link module:startup/steps/capabilities}. Moved out of that file,
 * unchanged, so it stays under its 500-line limit.
 *
 * @module startup/steps/capability-wiring/mcp-capability-deps
 */
import type { McpCapabilityDeps } from '../../../services/mesh/mcp-capability-deps.js';
import { runtimeRegistry } from '../../../services/core/runtime-registry.js';
import type { ServerRefs } from '../../server-refs.js';

/**
 * The eight `mcp.*` verbs' deps, over the same service the injection factory
 * reads, so a server added through the gated capability is what the next
 * session injects. Present only when meshCore initialized (the service needs
 * the agent registry to resolve workspace paths). `resolveDiscoveredFallback`
 * backs `mcp.import` when a workspace `.mcp.json` cannot resolve a name: the
 * agent's own runtime may hold an already-captured connection from a prior
 * turn (claude-code's cache). Resolved lazily and only on the file miss, so it
 * never runs for the common `.mcp.json` case.
 *
 * @param refs - The server's live references.
 * @returns The deps, or `undefined` without the MCP server service or the mesh.
 */
export function mcpCapabilityDepsOf(refs: ServerRefs): McpCapabilityDeps | undefined {
  if (!refs.agentMcpServerService || !refs.meshCore) return undefined;
  const agentRegistry = refs.meshCore.agentRegistry;
  return {
    service: refs.agentMcpServerService,
    agents: agentRegistry,
    // The OAuth engine backing `mcp.signin`/`mcp.poll_signin` (DOR-942); the
    // same instance the injection token provider reads and the callback route
    // completes into.
    ...(refs.agentMcpOAuthService && { oauth: refs.agentMcpOAuthService }),
    resolveDiscoveredFallback: (agentId: string, name: string) => {
      const agent = agentRegistry.get(agentId);
      if (!agent) return null;
      const runtime = runtimeRegistry.has(agent.runtime)
        ? runtimeRegistry.get(agent.runtime)
        : runtimeRegistry.getDefault();
      return runtime.getMcpServerConfig?.(agent.projectPath, name) ?? null;
    },
  };
}
