/**
 * The tools port the loopback listener calls, composed at boot (spec
 * `computer-side-starts-alone` §5.1, step C10-4).
 *
 * The tools are the registry's in-session projection; a call's run is the one
 * its turn binding was linked to (C10-2), read from the run record installed
 * at boot. Before the record is installed no binding has a run, so every call
 * is refused. Tools a list leaves out (past the 256-tool cap, or too large to
 * list) are logged once each.
 *
 * @module startup/agent-tool-reach/agent-tools-port
 */
import type { Db } from '@dorkos/db';
import type { ToolsPort } from '@dorkos/shared/tools-port';
import { logger } from '../../lib/logger.js';
import type { CapabilityRegistry } from '../../services/core/capabilities/index.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { AgentIdentity } from '../../services/core/agent-identity/index.js';
import type { ServerPrincipalProof } from '../../services/core/connections-lease/index.js';
import {
  createAgentRuntimeMcpServer,
  type ToolShapes,
} from '../../services/runtimes/connector-mcp/index.js';
import { getRunRecord } from '../../services/runs/index.js';
import { createRunBindings } from '../../services/runs/run-bindings.js';
import { createToolsPort, type LoopbackCaller } from '../../services/tools-port/index.js';
import type { LoopbackHoldOf } from './loopback-hold.js';
import { registryToolShapes, registryToolSource } from './registry-tool-source.js';

/** What boot composes the loopback tools port from. */
export interface AgentToolsWiring {
  /** The machine store, for the binding links. */
  readonly db: Db;
  /** The composed capability registry. */
  readonly registry: CapabilityRegistry;
  /** The loopback hold (C10-5b); without it every ask answers with the poll payload. */
  readonly hold?: LoopbackHoldOf;
}

/**
 * Compose the port and the shapes the listener registers tools with.
 *
 * @param wiring - The machine store (for the binding links), the registry, and the hold.
 */
export function agentToolsPort(wiring: AgentToolsWiring): {
  port: ToolsPort<LoopbackCaller>;
  shapes: ToolShapes;
} {
  const { db, registry } = wiring;
  const port = createToolsPort({
    source: registryToolSource(registry, wiring.hold),
    runs: {
      runOfBinding: (bindingId) => {
        const store = getRunRecord()?.store;
        return store ? createRunBindings(db, store).runOf(bindingId) : undefined;
      },
      liveRunOf: (chatId) => getRunRecord()?.store.liveRunOf(chatId),
    },
    tellLeftOut: (left) =>
      logger.warn('[tools-port] tools were left out of an agent’s DorkOS tool list', left),
  });
  return { port, shapes: registryToolShapes(registry) };
}

/** One port per registry, so a tool left out of a list is told once per process. */
const composed = new WeakMap<CapabilityRegistry, ReturnType<typeof agentToolsPort>>();

/**
 * The DorkOS tool server for one loopback turn, over the boot's one port.
 *
 * @param wiring - The machine store, the registry and the loopback hold.
 * @param principal - The turn-bound principal the listener verified.
 * @param identity - The agent identity resolved from it.
 * @param hidden - Tools this caller is not shown.
 * @param runtimeHidden - The part of `hidden` its runtime is not shown yet, without Blocked tools.
 */
export function agentToolsServer(
  wiring: AgentToolsWiring,
  principal: ServerPrincipalProof,
  identity: AgentIdentity,
  hidden: ReadonlySet<string>,
  runtimeHidden: ReadonlySet<string>
): Promise<McpServer> {
  let wired = composed.get(wiring.registry);
  if (!wired) {
    wired = agentToolsPort(wiring);
    composed.set(wiring.registry, wired);
  }
  return createAgentRuntimeMcpServer(wired.port, wired.shapes, principal, identity, {
    hidden,
    runtimeHidden,
  });
}
