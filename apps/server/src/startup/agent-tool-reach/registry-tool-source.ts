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
 * An in-process call (Claude Code's in-session server, C11-2b) runs under the
 * facts and hold its caller carries, built by `in-session-call.ts` exactly as
 * that server's calls always were: `mcpServer: 'in-session'` on an ordinary
 * tool, none on a connection tool, which it may call only when its launch
 * lists the connection tools. The loopback's list is unchanged.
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
import { isConnectorRuntimeCapabilityId } from '../../services/connectors/runtime-capability-scope.js';
import { agentRuntimeCallerFacts } from '../../services/runtimes/connector-mcp/index.js';
import type { ToolShapes } from '../../services/runtimes/connector-mcp/index.js';
import {
  ToolCallNotYours,
  type InProcessCaller,
  type SourceTool,
  type ToolSource,
  SUB_CALL_TOOLS,
  type SourceCallDoor,
} from '../../services/tools-port/index.js';
import { factsAtFrozenLevel, invokeInSessionCapability } from './in-session-call.js';
import type { LoopbackHoldOf } from './loopback-hold.js';
import { invokeWireToolCall } from './wire-tool-call.js';

/** A connection tool an in-process caller's launch lists, by its capability id. */
function connectionToolOf(registry: CapabilityRegistry, name: string, caller: InProcessCaller) {
  if (!caller.connectorTools || !isConnectorRuntimeCapabilityId(name)) return undefined;
  return registry.get(name);
}

/**
 * A call's facts with the port's door to its inner tools added (§5.11).
 *
 * @param facts - The caller's per-call facts.
 * @param door - The door, bound to this caller and run, and the outer call's id.
 */
function withDoor(facts: InProcessCaller['facts'], door: SourceCallDoor): InProcessCaller['facts'] {
  return async (capabilityId, signal) => {
    const resolved = await facts(capabilityId, signal);
    if (!resolved) return resolved;
    return {
      ...resolved,
      subCall: door.subCall,
      ...(door.subCallOf ? { subCallOf: door.subCallOf } : {}),
    };
  };
}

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
    has(name, caller) {
      return (
        capabilityNamed(name) !== undefined ||
        connectionToolOf(registry, name, caller) !== undefined
      );
    },
    capabilityIdOf(name) {
      // A connection tool makes no inner call, so only the in-session tools resolve.
      return capabilityNamed(name)?.id;
    },
    async invoke(name, input, caller, signal, frozen, door) {
      // An inner call reaches an internal capability by id; nothing else names one (§5.11).
      const internal = door?.subCallOf !== undefined && SUB_CALL_TOOLS.includes(name);
      const capability = capabilityNamed(name) ?? (internal ? registry.get(name) : undefined);
      if (caller.transport === 'in-process') {
        // An ended run's background work is decided at the level that run ended at (C11-3).
        const frozenFacts = frozen ? factsAtFrozenLevel(caller.facts, frozen) : caller.facts;
        const facts = door ? withDoor(frozenFacts, door) : frozenFacts;
        const how = { facts, ...(caller.hold ? { hold: caller.hold } : {}) };
        if (capability) {
          return invokeInSessionCapability(
            registry,
            capability,
            input,
            { ...how, mcpServer: 'in-session' },
            signal
          );
        }
        const principalBound = connectionToolOf(registry, name, caller);
        if (!principalBound) throw new Error(`No in-session tool named ${name}.`);
        return invokeInSessionCapability(registry, principalBound, input, how, signal);
      }
      if (!capability) throw new Error(`No in-session tool named ${name}.`);
      // A call from an agent computer (W12, `wire-tool-call.ts`). It gets no door to inner tools:
      // the browser seat's tools run on the home only until W15 (Security, §5.11).
      if (caller.transport === 'wire') {
        return invokeWireToolCall(registry, capability, input, caller, signal, frozen);
      }
      if (!signal) throw new Error('A loopback call carries its signal.');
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
          ...(door ? { subCall: door.subCall } : {}),
          ...(door?.subCallOf ? { subCallOf: door.subCallOf } : {}),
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
