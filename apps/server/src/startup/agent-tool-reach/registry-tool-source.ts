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
import {
  CapabilityHoldUnbound,
  type CapabilityRegistry,
} from '../../services/core/capabilities/index.js';
import {
  capabilitiesForMcpServer,
  capabilityMcpInputObject,
  deriveMcpAnnotations,
  invokeCapabilityAsMcpResult,
} from '../../services/core/capabilities/mcp-projection.js';
import { agentRuntimeCallerFacts } from '../../services/runtimes/connector-mcp/index.js';
import type { ToolShapes } from '../../services/runtimes/connector-mcp/index.js';
import {
  ToolCallNotYours,
  type SourceTool,
  type ToolSource,
} from '../../services/tools-port/index.js';
import type { LoopbackHoldOf } from './loopback-hold.js';

/**
 * Build the port's tool source over the registry.
 *
 * @param registry - The composed capability registry.
 * @param holdOf - The loopback hold (C10-5b); without it every ask answers with the poll payload.
 */
export function registryToolSource(
  registry: CapabilityRegistry,
  holdOf?: LoopbackHoldOf
): ToolSource {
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
              // Copied through JSON: Zod shares sub-objects between places, and a list
              // entry must be plain JSON to cross `tools.list`.
              inputSchema: JSON.parse(
                JSON.stringify(
                  z.toJSONSchema(capabilityMcpInputObject(capability), { io: 'input' })
                )
              ) as Record<string, unknown>,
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
      const held = invokeCapabilityAsMcpResult(
        registry,
        capability.id,
        input,
        {
          ...agentRuntimeCallerFacts(caller.principal, caller.identity),
          cwd: claims.agentPath,
          serverPrincipal: caller.principal,
          runtimeHiddenToolNames: caller.runtimeHiddenToolNames,
          mcpServer: 'in-session',
        },
        // A fresh ask waits for the person when the turn can hold one (C10-5b), else polls.
        holdOf ? await holdOf(caller, signal) : undefined,
        signal
      );
      // A yes for a call whose binding was revoked while it waited runs nothing (C10-5d).
      return held.catch((error: unknown) => {
        if (error instanceof CapabilityHoldUnbound) throw new ToolCallNotYours('a revoked binding');
        throw error;
      });
    },
  };
}

/**
 * The Zod shapes the loopback listener registers each listed tool with: the
 * same full input object and, for a tool whose answer is exact, the same
 * output it registered before the port, so its list does not move (D1).
 *
 * @param registry - The composed capability registry.
 */
export function registryToolShapes(registry: CapabilityRegistry): ToolShapes {
  const named = (name: string) =>
    capabilitiesForMcpServer(registry, 'in-session').find(
      (capability) => capability.surfaces.mcp?.toolName === name
    );
  return {
    input: (name) => {
      const capability = named(name);
      return capability ? capabilityMcpInputObject(capability) : undefined;
    },
    output: (name) => {
      const capability = named(name);
      return capability?.surfaces.mcp?.structuredOutput ? capability.output : undefined;
    },
  };
}
