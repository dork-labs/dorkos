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
 * Claude Code's in-session server calls the same composition
 * ({@link inProcessToolsPort}, C11-2b), one per registry, with no binding
 * links: an in-process call's run is the one its chat's turn is running now,
 * which the caller carries and the run rule checks against the record.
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
import { runInToolCallScope } from '../../services/record/audit/index.js';
import { createRunBindings } from '../../services/runs/run-bindings.js';
import {
  createToolsPort,
  type LoopbackCaller,
  type ServerToolsPort,
} from '../../services/tools-port/index.js';
import { agentPausedOnSpace, backgroundCalls } from './background-call-reads.js';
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
 * The one composition both callers' ports are made by.
 *
 * @param registry - The composed capability registry.
 * @param db - The machine store, for the loopback's binding links; none for the in-process port.
 * @param hold - The loopback hold, when there is one.
 */
function composeAgentToolsPort(
  registry: CapabilityRegistry,
  db: Db | undefined,
  hold: LoopbackHoldOf | undefined
): ServerToolsPort {
  return createToolsPort({
    source: registryToolSource(registry, hold),
    runs: {
      runOfBinding: (bindingId) => {
        const store = getRunRecord()?.store;
        return store && db ? createRunBindings(db, store).runOf(bindingId) : undefined;
      },
      // A write transaction per call (it retires dead runs before it reads), as the
      // loopback has always paid; an in-process call pays the same.
      liveRunOf: (chatId) => getRunRecord()?.store.liveRunOf(chatId),
      agentPaused: agentPausedOnSpace,
      // Read at the call: boot wires them after the port's first composition may run (C11-3).
      get background() {
        return backgroundCalls();
      },
    },
    tellLeftOut: (left) =>
      logger.warn('[tools-port] tools were left out of an agent’s DorkOS tool list', left),
    // A tool's inner calls link to the call that made them (§5.11).
    callScope: runInToolCallScope,
  });
}

/**
 * Compose the port and the shapes the listener registers tools with.
 *
 * @param wiring - The machine store (for the binding links), the registry, and the hold.
 */
function agentToolsPort(wiring: AgentToolsWiring): {
  port: ToolsPort<LoopbackCaller>;
  shapes: ToolShapes;
} {
  const { db, registry } = wiring;
  return {
    port: composeAgentToolsPort(registry, db, wiring.hold),
    shapes: registryToolShapes(registry),
  };
}

/** The in-process port per registry, so each registry has one. */
const inProcess = new WeakMap<CapabilityRegistry, ServerToolsPort>();

/**
 * The tools port Claude Code's in-session server calls through (C11-2b).
 *
 * @param registry - The registry the server lists from.
 */
export function inProcessToolsPort(registry: CapabilityRegistry): ServerToolsPort {
  let port = inProcess.get(registry);
  if (!port) {
    port = composeAgentToolsPort(registry, undefined, undefined);
    inProcess.set(registry, port);
  }
  return port;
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
