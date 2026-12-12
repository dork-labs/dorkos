/**
 * The registry's tools for Claude Code's in-session server, and the one way a
 * call from that server may skip the tools port (spec
 * `computer-side-starts-alone` §5.1, C11-2b).
 *
 * The server's call goes through the port. A build's tool list comes from
 * {@link sealedInSessionTools}, which hands back the list and an opaque handle,
 * never a callable: the registry call behind the handle is reached only through
 * {@link directInSessionCall}, whose every call site names its reason as a
 * string literal and is counted by `pnpm check:in-session-direct`.
 * {@link inSessionCapabilityTools} stays for tests and introspection.
 *
 * @module startup/agent-tool-reach/in-session-tool-set
 */
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { McpServerId } from '@dorkos/shared/capabilities';
import { logger } from '../../lib/logger.js';
import type {
  CapabilityDefinition,
  CapabilityRegistry,
} from '../../services/core/capabilities/index.js';
import {
  capabilitiesForMcpServer,
  capabilityMcpInputObject,
  deriveMcpAnnotations,
} from '../../services/core/capabilities/mcp-projection.js';
import { CONNECTOR_RUNTIME_CAPABILITY_IDS } from '../../services/connectors/runtime-capability-scope.js';
import type {
  InSessionTool,
  InSessionToolSet,
} from '../../services/runtimes/claude-code/mcp-tools/index.js';
import { searchHintFrom } from '../../services/runtimes/shared/tools/tool-exposure-policy.js';
import {
  invokeInSessionCapability,
  type InSessionCallFacts,
  type InSessionCapabilityHold,
} from './in-session-call.js';

/** How {@link inSessionCapabilityTools} lists and calls. */
export interface InSessionCapabilityOptions {
  /** Which server's tool list to project; the in-session server's by default. */
  readonly transport?: McpServerId;
  /**
   * The caller facts each call carries, resolved per call. Omitted in tests and
   * introspection paths, which then invoke unattributed.
   */
  readonly facts?: InSessionCallFacts;
  /**
   * The in-session hold (DOR-939, DOR-1004). When present, a fresh destructive
   * ask HOLDS inline awaiting the person's decision and resumes on a grant, and a
   * capability declaring `inSessionCard` draws its card in the conversation.
   */
  readonly hold?: InSessionCapabilityHold;
  /** Tools left out of the list. Applies to the ordinary tools only. */
  readonly hidden?: ReadonlySet<string>;
  /** Whether to list the principal-bound connection tools after the ordinary ones. */
  readonly connectorTools?: boolean;
}

/**
 * What a capability's search hint is derived from: its title, or, for a tool
 * that moved off the hand gate, its description, as its hint always was (C9a).
 *
 * @param capability - The capability being listed.
 */
export function searchHintSourceOf(
  capability: Pick<CapabilityDefinition, 'title' | 'description' | 'surfaces'>
): string {
  return capability.surfaces.mcp?.searchHintFrom === 'description'
    ? capability.description
    : capability.title;
}

/**
 * The registry's tools for one in-session server: the capabilities advertised
 * on `transport` (minus the hidden ones), then, when asked, the principal-bound
 * connection tools, which declare no ordinary MCP surface and are listed under
 * their capability ids. Each listed tool carries the registry's full input
 * object, so unknown fields still reach validation, and each call runs through
 * the registry under the facts `options.facts` resolves for it.
 *
 * @param registry - The composed capability registry.
 * @param options - Which list, the caller facts, the hold and what to leave out.
 */
export function inSessionCapabilityTools(
  registry: CapabilityRegistry,
  options: InSessionCapabilityOptions = {}
): InSessionToolSet {
  const transport = options.transport ?? 'in-session';
  const hidden = options.hidden ?? new Set<string>();
  const ordinary = new Map<string, CapabilityDefinition>();
  const connector = new Map<string, CapabilityDefinition>();
  const tools: InSessionTool[] = [];
  for (const capability of capabilitiesForMcpServer(registry, transport)) {
    const name = capability.surfaces.mcp!.toolName;
    if (hidden.has(name)) continue;
    ordinary.set(name, capability);
    const searchHint = searchHintFrom(searchHintSourceOf(capability));
    tools.push({
      name,
      description: capability.description,
      inputSchema: capabilityMcpInputObject(capability),
      ...(searchHint ? { searchHint } : {}),
    });
  }
  for (const capabilityId of options.connectorTools ? CONNECTOR_RUNTIME_CAPABILITY_IDS : []) {
    const capability = registry.get(capabilityId);
    if (!capability) {
      throw new Error(`Connector runtime capability '${capabilityId}' is not registered.`);
    }
    connector.set(capability.id, capability);
    const searchHint = searchHintFrom(capability.title ?? capability.description);
    tools.push({
      name: capability.id,
      description: capability.description,
      inputSchema: capabilityMcpInputObject(capability),
      annotations: deriveMcpAnnotations(capability),
      ...(searchHint ? { searchHint } : {}),
    });
  }
  return {
    tools,
    async call(name, args, signal) {
      const listed = ordinary.get(name);
      if (listed) {
        return invokeInSessionCapability(
          registry,
          listed,
          args,
          // The server this tool list belongs to rides along, so the request
          // tool reaches only what this surface lists (spec D8).
          { facts: options.facts, hold: options.hold, mcpServer: transport },
          signal
        );
      }
      const principalBound = connector.get(name);
      if (!principalBound) throw new Error(`No in-session tool named ${name}.`);
      return invokeInSessionCapability(
        registry,
        principalBound,
        args,
        { facts: options.facts, hold: options.hold },
        signal
      );
    },
  };
}

/** A handle on one build's direct registry call; not callable on its own. */
export interface DirectCallHandle {
  readonly __directCall: unique symbol;
}

/** Each handle's registry call, reachable only from {@link directInSessionCall}. */
const directCalls = new WeakMap<DirectCallHandle, InSessionToolSet['call']>();

/**
 * One build's tool list, and a handle for {@link directInSessionCall}.
 *
 * @param registry - The composed capability registry.
 * @param options - Which list, the caller facts, the hold and what to leave out.
 */
export function sealedInSessionTools(
  registry: CapabilityRegistry,
  options: InSessionCapabilityOptions
): { tools: readonly InSessionTool[]; direct: DirectCallHandle } {
  const set = inSessionCapabilityTools(registry, options);
  const direct = Object.freeze({}) as DirectCallHandle;
  directCalls.set(direct, set.call);
  return { tools: set.tools, direct };
}

/** Why an in-session call went straight to the registry rather than through the tools port. */
export type DirectCallReason = 'no-registered-agent' | 'no-live-run';

/** One call that skips the port: what it is and which chat made it. */
export interface DirectCall {
  /** The tool's listed name. */
  readonly name: string;
  /** The arguments, as the SDK checked them. */
  readonly args: Record<string, unknown>;
  /** The SDK's per-call signal, when it sends one. */
  readonly signal: AbortSignal | undefined;
  /** The chat that made it, for the log line. */
  readonly sessionId: string | undefined;
}

/**
 * The one way an in-session call skips the tools port: straight to the
 * registry, under the same caller facts and hold, as every call went before
 * C11-2b. Kept for a session whose identity is no registered agent (the port
 * never guesses one) and for a call made while its chat has no live run in
 * this process (a warm-up, a `/compact` outside the dispatcher). Each call
 * site names its reason as a string literal: `pnpm check:in-session-direct`
 * counts them by reason, and the count only falls. A call with no live run is
 * logged at warn, so a change that sent every call this way would be seen.
 *
 * @param reason - Why this call skips the port.
 * @param handle - The build's handle from {@link sealedInSessionTools}.
 * @param call - The tool, its arguments, its signal and its chat.
 */
export function directInSessionCall(
  reason: DirectCallReason,
  handle: DirectCallHandle,
  call: DirectCall
): Promise<CallToolResult> {
  const run = directCalls.get(handle);
  if (!run) throw new Error('No in-session tool set for this handle.');
  const line = { tool: call.name, sessionId: call.sessionId, reason };
  if (reason === 'no-live-run')
    logger.warn('[in-session-tools] a call went straight to the registry: no live run', line);
  else logger.debug('[in-session-tools] a call went straight to the registry', line);
  return run(call.name, call.args, call.signal);
}
