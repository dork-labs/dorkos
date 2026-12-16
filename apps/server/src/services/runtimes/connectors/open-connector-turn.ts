/**
 * Open a turn's connected apps, or let the turn run without them.
 *
 * A runtime that opens its connected-apps binding before the turn starts
 * (Codex, Doe, OpenCode) used to fail the whole turn when the chat had no
 * recorded agent — a chat started in an agent's folder without naming the
 * agent (DOR-2752). Retrying never helped. Running that turn without connected
 * apps is the honest outcome: there is no agent to grant them to, and the chat
 * still answers. Every other refusal still fails the turn.
 *
 * @module services/runtimes/connectors/open-connector-turn
 */
import { logger } from '../../../lib/logger.js';
import type {
  ConnectorRuntime,
  ConnectorRuntimePrincipalPort,
  ConnectorTurnOwnership,
  OpenConnectorTurnInput,
  OpenConnectorTurnResult,
} from '../../core/connections-lease/index.js';
import { ConnectorRuntimeAuthorityError } from '@dorkos/shared/connections-lease';
import {
  connectorRuntimeHeaders,
  type ConnectorRuntimeMcpInjection,
  type ConnectorRuntimeTools,
} from '../connector-tools.js';
import {
  ConnectorTurnLeaseSupervisor,
  type ConnectorLeaseLoss,
  type ConnectorTurnLeaseSupervisorHandle,
} from './connector-turn-lease-supervisor.js';
import { registerChatPrincipal } from './chat-principals.js';

/** What one turn asks for when it opens its connected apps. */
export interface OpenConnectorTurnRequest {
  /** The runtime running the turn. */
  runtime: ConnectorRuntime;
  /** The canonical DorkOS session id. */
  sessionId: string;
  /** The agent directory the turn claims to run as. */
  agentPath: string;
  /** The turn's canonical working directory. */
  cwd: string;
  /** Aborts when the turn is cancelled. */
  signal: AbortSignal;
  /** Whether this turn is still the session's current one. */
  isCurrent: () => boolean;
  /** Read live facts from this same owner when the adapter supplies them. */
  readToolTurn?: ConnectorTurnOwnership['readToolTurn'];
  /** Called when the binding's lease is lost mid-turn. */
  onLost: (loss: ConnectorLeaseLoss) => void;
}

/** An opened binding, its lease supervisor, and the MCP injection it grants. */
export interface OpenedConnectorTurn {
  /** The binding, revoked by the runtime when the turn ends. */
  binding: OpenConnectorTurnResult;
  /** Keeps the binding's lease alive; stopped when the turn ends. */
  supervisor: ConnectorTurnLeaseSupervisorHandle;
  /** The connector-only MCP server the turn's model reaches. */
  injection: ConnectorRuntimeMcpInjection;
}

/**
 * Open the binding, or return `null` when the chat has no recorded agent.
 * Any other refusal or failure, a cancelled turn, or a turn a newer one
 * replaced still throws, exactly as before.
 *
 * @param principals - The runtime principal port.
 * @param input - The turn's binding request.
 * @param ownership - Whether this turn is still the session's current one.
 */
export async function openTurnOrSkip(
  principals: Pick<ConnectorRuntimePrincipalPort, 'openTurn'>,
  input: OpenConnectorTurnInput,
  ownership: ConnectorTurnOwnership
): Promise<OpenConnectorTurnResult | null> {
  try {
    return await principals.openTurn(input, ownership);
  } catch (err) {
    input.signal.throwIfAborted();
    const unrecorded =
      err instanceof ConnectorRuntimeAuthorityError && err.code === 'agent_unrecorded';
    if (!unrecorded || !ownership.isCurrent()) throw err;
    logger.warn('[connectors] chat has no recorded agent; this turn runs without connected apps', {
      runtime: input.runtime,
      sessionId: input.canonicalSessionId,
    });
    return null;
  }
}

/**
 * What a turn does when its binding's lease is lost mid-turn (revoked, expired,
 * a new owner): log it and end the turn's tool lifetime, as Doe aborts its turn.
 * A DorkOS tool call held for a person's yes then ends, hands its delivery claim
 * back, and a later yes runs nothing past the listener's bearer check (spec
 * `computer-side-starts-alone` §5.1, C10-5c; Security's H1).
 *
 * @param label - The runtime's log prefix.
 * @param endTools - Ends the turn's tool lifetime (its tool-turn context's `close`).
 */
export function endToolsOnLeaseLoss(
  label: string,
  endTools: () => void
): (loss: ConnectorLeaseLoss) => void {
  return (loss) => {
    logger.warn(`${label} Connections lease lost; its tools end`, loss);
    endTools();
  };
}

/**
 * Start the lease supervisor that keeps an opened binding alive for its turn.
 *
 * @param tools - The server's connector runtime tools.
 * @param binding - The binding {@link openTurnOrSkip} opened.
 * @param request - The turn's runtime, signal and lease-lost handler.
 */
export function startConnectorLease(
  tools: ConnectorRuntimeTools,
  binding: OpenConnectorTurnResult,
  request: Pick<OpenConnectorTurnRequest, 'runtime' | 'signal' | 'onLost'>
): ConnectorTurnLeaseSupervisorHandle {
  const createSupervisor =
    tools.createLeaseSupervisor ?? ((options) => new ConnectorTurnLeaseSupervisor(options));
  return createSupervisor({
    principals: tools.principals,
    bindingId: binding.bindingId,
    permit: binding.renewalPermit,
    runtime: request.runtime,
    expiresAt: binding.expiresAt,
    signal: request.signal,
    onLost: request.onLost,
  });
}

/**
 * Compose the runtime endpoints and bind prompt discovery to this exact turn.
 *
 * @param tools - The server's connector runtime tools.
 * @param binding - The current binding created by the canonical principal port.
 * @param request - The runtime, canonical directory and cancellation signal.
 */
export function connectorInjectionForTurn(
  tools: ConnectorRuntimeTools,
  binding: OpenConnectorTurnResult,
  { runtime, cwd, signal }: Pick<OpenConnectorTurnRequest, 'runtime' | 'cwd' | 'signal'>
): ConnectorRuntimeMcpInjection {
  const { readOfferedAgentTools } = tools;
  let listed: Promise<ReadonlySet<string>> | undefined;
  return {
    url: tools.listenerUrl,
    agentToolsUrl: tools.agentToolsUrl,
    headers: connectorRuntimeHeaders({ bearer: binding.bearer, runtime, canonicalCwd: cwd }),
    ...(readOfferedAgentTools && {
      offeredAgentTools: () =>
        signal.aborted
          ? Promise.resolve(new Set<string>())
          : (listed ??= readOfferedAgentTools({
              bearer: binding.bearer,
              bindingId: binding.bindingId,
              expectedRuntime: runtime,
              expectedCanonicalCwd: cwd,
              signal,
            })),
    }),
  };
}

/**
 * Open the binding, its lease and its MCP injection, or return `null` when the
 * chat has no recorded agent ({@link openTurnOrSkip}).
 *
 * @param tools - The server's connector runtime tools.
 * @param request - The turn's binding request.
 */
export async function openConnectorTurn(
  tools: ConnectorRuntimeTools,
  request: OpenConnectorTurnRequest
): Promise<OpenedConnectorTurn | null> {
  const { runtime, sessionId, agentPath, cwd, signal, isCurrent, readToolTurn, onLost } = request;
  const binding = await openTurnOrSkip(
    tools.principals,
    { runtime, canonicalSessionId: sessionId, agentPath, canonicalCwd: cwd, signal },
    { isCurrent, ...(readToolTurn ? { readToolTurn } : {}) }
  );
  if (!binding) return null;
  try {
    const lease = startConnectorLease(tools, binding, request);
    const injection = connectorInjectionForTurn(tools, binding, request);
    const leave = offerTurnToShell(tools, binding, request);
    // The runtime stops the lease when the turn ends: the shell's offer ends with it.
    const supervisor: ConnectorTurnLeaseSupervisorHandle = {
      get state() {
        return lease.state;
      },
      stop: () => {
        leave();
        lease.stop();
      },
      assertUsable: () => lease.assertUsable(),
    };
    return { binding, supervisor, injection };
  } catch (err) {
    // The runtime never saw this binding, so it cannot revoke it.
    try {
      await tools.principals.revoke(binding.bindingId, 'setup_failed');
    } catch {
      // The binding's own expiry still ends it.
    }
    throw err;
  }
}

/**
 * Offer an opened turn's principal to a command in its shell (the agent-shell connector door,
 * DOR-5645): the same resolve its listener's MCP tools make with this binding's bearer, which
 * the bearer never leaves the server for. It leaves when the turn ends (its lease stops), when it
 * is cancelled, and the first time the binding is refused (revoked, expired), so an ended turn
 * gives nothing.
 *
 * @param tools - The server's connector runtime tools.
 * @param binding - The opened binding.
 * @param request - The turn's runtime, chat, directory and signal.
 * @returns Leaves, for the lease's stop.
 */
function offerTurnToShell(
  tools: ConnectorRuntimeTools,
  binding: OpenConnectorTurnResult,
  { runtime, sessionId, cwd, signal }: OpenConnectorTurnRequest
): () => void {
  const leave = registerChatPrincipal(sessionId, {
    answersTo: (id) => id === sessionId,
    resolve: async () => {
      const resolved = await tools.principals.resolve({
        bearer: binding.bearer,
        expectedRuntime: runtime,
        expectedCanonicalCwd: cwd,
      });
      if (resolved.status !== 'refused') return resolved.principal;
      leave();
      throw new Error('This turn’s connected apps have ended.');
    },
  });
  signal.addEventListener('abort', leave, { once: true });
  return leave;
}
