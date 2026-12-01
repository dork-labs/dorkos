/**
 * The tools port's tools, over the capability registry (spec
 * `computer-side-starts-alone` §5.1, step C10-3).
 *
 * The same projection the loopback listener registers today: the in-session
 * capabilities, their full input objects, the derived hints, and a call run
 * through `invokeCapabilityAsMcpResult` under the caller facts every loopback
 * call carries (`agentRuntimeCallerFacts`, the bearer's folder and the
 * principal itself). Boot code may import every domain, so this lives here.
 *
 * @module startup/agent-tool-reach/registry-tool-source
 */
import { z } from 'zod';
import type { CapabilityRegistry } from '../../services/core/capabilities/index.js';
import {
  capabilitiesForMcpServer,
  capabilityMcpInputObject,
  deriveMcpAnnotations,
  invokeCapabilityAsMcpResult,
} from '../../services/core/capabilities/mcp-projection.js';
import { agentRuntimeCallerFacts } from '../../services/runtimes/connector-mcp/index.js';
import type { SourceTool, ToolSource } from '../../services/tools-port/index.js';

/**
 * Build the port's tool source over the registry.
 *
 * @param registry - The composed capability registry.
 */
export function registryToolSource(registry: CapabilityRegistry): ToolSource {
  /** The in-session capability listed under a name. */
  function capabilityNamed(name: string) {
    return capabilitiesForMcpServer(registry, 'in-session').find(
      (capability) => capability.surfaces.mcp?.toolName === name
    );
  }
  return {
    tools() {
      return capabilitiesForMcpServer(registry, 'in-session').flatMap(
        (capability): SourceTool[] => {
          const mcp = capability.surfaces.mcp;
          if (!mcp) return [];
          return [
            {
              name: mcp.toolName,
              description: capability.description,
              inputSchema: z.toJSONSchema(capabilityMcpInputObject(capability)) as Record<
                string,
                unknown
              >,
              annotations: deriveMcpAnnotations(capability),
              structured: mcp.structuredOutput === true,
            },
          ];
        }
      );
    },
    async invoke(name, input, caller, signal) {
      const capability = capabilityNamed(name);
      if (!capability) throw new Error(`No in-session tool named ${name}.`);
      const claims = caller.principal.claims;
      if (claims.kind !== 'runtime') throw new Error('A runtime principal is required.');
      return invokeCapabilityAsMcpResult(
        registry,
        capability.id,
        input,
        {
          ...agentRuntimeCallerFacts(caller.principal, caller.identity),
          cwd: claims.agentPath,
          serverPrincipal: caller.principal,
          mcpServer: 'in-session',
        },
        undefined,
        signal
      );
    },
  };
}
