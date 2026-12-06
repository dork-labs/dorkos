/**
 * Server-local connector tool injection shared by concrete runtime adapters.
 *
 * This contract deliberately does not extend the shared `AgentRuntime` port:
 * connector turn authority is a server composition concern and must never
 * become a client-facing runtime capability.
 *
 * @module services/runtimes/connector-tools
 */
import { DORKOS_CONNECTIONS_SERVER_NAME } from '@dorkos/shared/global-mcp-schemas';
import type {
  ConnectorRuntime,
  ConnectorRuntimePrincipalPort,
  ConnectorThreadKeyPort,
  ResolveConnectorTurnInput,
} from '../core/connections-lease/index.js';
import type { ConnectorTurnLeaseSupervisorFactory } from './connectors/connector-turn-lease-supervisor.js';
import { CONNECTOR_REQUEST_LIVE_HOLD_MS } from '../connectors/runtime-capability-scope.js';
import { CAPABILITY_APPROVAL_HOLD_CAP_MS } from '../core/capabilities/capability-approval-hold.js';
import { CAPABILITY_HOLD_PAUSE_GRACE_MS } from '../session/session-state-projector.js';

/** Header carrying the short-lived internal runtime bearer. */
export const CONNECTOR_RUNTIME_AUTHORIZATION_HEADER = 'Authorization';
/** Header constraining a bearer to the adapter that opened it. */
export const CONNECTOR_RUNTIME_KIND_HEADER = 'X-DorkOS-Connector-Runtime';
/** Header constraining a bearer to the runtime's canonical working directory. */
export const CONNECTOR_RUNTIME_CWD_HEADER = 'X-DorkOS-Connector-Cwd';
/** Dedicated MCP server name used by Codex, OpenCode and Doe; on the reserved list (DOR-3600). */
export const CONNECTOR_RUNTIME_MCP_SERVER_NAME = DORKOS_CONNECTIONS_SERVER_NAME;

/**
 * The longest one call on the connection tools may run before the runtime
 * gives up on it, set on the `dorkos_connections` server for Codex and
 * OpenCode (DOR-2503). Two calls there legitimately wait on a person: an
 * access request held for their answer, and an action that holds for its
 * approval. Both runtimes default far below either (Codex five minutes, the
 * MCP client OpenCode uses one minute), so without this a held request died
 * as a tool error on the agent's side while the person could still answer.
 *
 * Derived from both holds by name, plus the grace the session projector keeps
 * past a hold, so raising either raises this. Claude Code's in-session server
 * sizes its own ceiling the same way (`claude-code/mcp-tools/tool-timeout.ts`).
 */
export const CONNECTOR_RUNTIME_TOOL_TIMEOUT_MS =
  Math.max(CONNECTOR_REQUEST_LIVE_HOLD_MS, CAPABILITY_APPROVAL_HOLD_CAP_MS) +
  CAPABILITY_HOLD_PAUSE_GRACE_MS;

/** Environment variables holding connector listener header values for Codex. */
export const CONNECTOR_RUNTIME_HEADER_ENV = {
  authorization: 'DORKOS_CONNECTOR_MCP_AUTHORIZATION',
  runtime: 'DORKOS_CONNECTOR_MCP_RUNTIME',
  cwd: 'DORKOS_CONNECTOR_MCP_CWD',
} as const;

/** Server-derived access awareness; the revision never enters model context. */
export interface ConnectorAccessSnapshot {
  /** Number of accounts in the canonical granted-access inventory for this agent/session. */
  readonly accountCount: number;
  /** Opaque digest of scoped canonical grants and access state. */
  readonly revision: string;
}

/** Advisory names from the exact tool list of a current runtime binding. */
export type ReadOfferedAgentTools = (
  input: ResolveConnectorTurnInput & {
    bindingId: string;
    expectedCanonicalCwd: string;
    signal: AbortSignal;
  }
) => Promise<ReadonlySet<string>>;

/** Dependencies injected into a concrete runtime after the listener starts. */
export interface ConnectorRuntimeTools {
  /** Server-owned turn binding lifecycle. */
  readonly principals: ConnectorRuntimePrincipalPort;
  /**
   * Thread keys for a runtime that keeps a thread loaded across turns (Codex
   * on app-server, ADR 261005-113107). Absent, such a runtime injects no
   * listener-backed tools rather than putting a turn bearer in fixed config.
   */
  readonly threadKeys?: ConnectorThreadKeyPort;
  /** URL of the independently authenticated loopback MCP listener. */
  readonly listenerUrl: string;
  /** Loopback URL exposing the DorkOS capabilities declared for agent sessions. */
  readonly agentToolsUrl: string;
  /** Read the DorkOS tools offered to this turn for its prompt. */
  readonly readOfferedAgentTools?: ReadOfferedAgentTools;
  /** Read scoped awareness from canonical state, without opening runtime authority. */
  readonly accessSnapshot?: (
    agentId: string,
    sessionId: string
  ) => Promise<ConnectorAccessSnapshot>;
  /** Broker-owned exact predicate for the five private runtime connector capabilities. */
  readonly isConnectorCapabilityId: (id: string) => boolean;
  /** Testable process-local supervisor constructor; production uses the default. */
  readonly createLeaseSupervisor?: ConnectorTurnLeaseSupervisorFactory;
}

/** One turn's fixed connector-only MCP transport configuration. */
export interface ConnectorRuntimeMcpInjection {
  /** Internal loopback MCP URL. */
  readonly url: string;
  /** Same turn-bound listener's agent-safe DorkOS capability route. */
  readonly agentToolsUrl: string;
  /** Authenticated runtime headers fixed for this turn. */
  readonly headers: Record<string, string>;
  /** Advisory names bound to this turn. Never serialized to the runtime. */
  readonly offeredAgentTools?: () => Promise<ReadonlySet<string>>;
}

/** Server-local structural contract implemented by supported concrete runtimes. */
export interface ConnectorRuntimeToolConsumer {
  /** Install connector runtime tooling after boot initialized the listener. */
  setConnectorRuntimeTools(tools: ConnectorRuntimeTools): void;
}

/**
 * The runtime as a connector tool consumer, or undefined when it does not
 * implement the contract (a runtime that takes no connector tools).
 *
 * @param runtime - Any registered runtime.
 */
export function connectorRuntimeConsumer(
  runtime: unknown
): ConnectorRuntimeToolConsumer | undefined {
  if (
    typeof runtime === 'object' &&
    runtime !== null &&
    'setConnectorRuntimeTools' in runtime &&
    typeof (runtime as { setConnectorRuntimeTools?: unknown }).setConnectorRuntimeTools ===
      'function'
  ) {
    return runtime as ConnectorRuntimeToolConsumer;
  }
  return undefined;
}

/** Inputs required to build one runtime listener header set. */
export interface ConnectorRuntimeHeadersInput {
  /** Short-lived bearer returned by `openTurn`. */
  readonly bearer: string;
  /** Runtime adapter that opened the binding. */
  readonly runtime: ConnectorRuntime;
  /** Canonical runtime working directory checked on every listener request. */
  readonly canonicalCwd: string;
}

/**
 * Build the authenticated fixed headers injected into an MCP client.
 *
 * @param input - Bearer and server-derived runtime constraints.
 * @returns Header values for the internal listener.
 */
export function connectorRuntimeHeaders(
  input: ConnectorRuntimeHeadersInput
): Record<string, string> {
  return {
    [CONNECTOR_RUNTIME_AUTHORIZATION_HEADER]: `Bearer ${input.bearer}`,
    [CONNECTOR_RUNTIME_KIND_HEADER]: input.runtime,
    [CONNECTOR_RUNTIME_CWD_HEADER]: encodeURIComponent(input.canonicalCwd),
  };
}
