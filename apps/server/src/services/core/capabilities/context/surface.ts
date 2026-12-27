/**
 * The facts a door hands `registry.invoke` that ride through to the handler
 * unchanged on both of its branches, trusted and agent, plus who is calling.
 *
 * Each fact is copied only when the door set it, so a handler sees exactly
 * what the surface saw and never a key with an `undefined` value.
 * `agentIdentityPresented` rides on the trusted branch too: the registry
 * already refuses a trusted marker beside an agent identity, so there it can
 * only be false, and forwarding it anyway keeps "the handler sees what the
 * surface saw" true without a second rule.
 *
 * The caller comes only from a pass the door's builder minted
 * ({@link callerContext}, spec `send-to-an-agent` §6.2): a hand-built value is
 * dropped here, and so do the room author beside it ({@link roomAuthorContext}), the room
 * routes' caller ({@link roomCallerContext})
 * and a verified agent's binding ({@link callerBindingContext}).
 *
 * @module services/core/capabilities/context/surface
 */
import type { CapabilityInvocationContext } from '../registry.js';
import type { CapabilityDefinition } from '../capability-definition.js';
import { callerContext } from './caller.js';
import { roomAuthorContext } from './room-author.js';
import { roomCallerContext } from './room-caller.js';
import { callerBindingContext } from './caller-binding.js';
import { documentActorContext } from './document-actor.js';
import { httpAnswerContext } from './http-answer.js';
import { sessionAccountFacts } from '../../member-checks/member-directory.js';
import { wireComputerOf } from '../wire/wire-gate.js';

/**
 * The surface's half of the handler context.
 *
 * @param supplied - What the door handed `registry.invoke`.
 */
export function surfaceContext(supplied: CapabilityInvocationContext) {
  // The computer the call came from (W12), so a handler that makes a call of its own names it.
  const wireComputer = wireComputerOf(supplied);
  return {
    ...(wireComputer ? { wireComputer } : {}),
    ...(supplied.agentIdentityPresented ? { agentIdentityPresented: true } : {}),
    ...sessionAccountFacts(supplied),
    ...(supplied.sessionId ? { sessionId: supplied.sessionId } : {}),
    ...(supplied.cwd ? { cwd: supplied.cwd } : {}),
    ...(supplied.narrowedReads ? { narrowedReads: true as const } : {}),
    ...(supplied.turnSessionIds ? { turnSessionIds: supplied.turnSessionIds } : {}),
    ...(supplied.runtimeHiddenToolNames
      ? { runtimeHiddenToolNames: supplied.runtimeHiddenToolNames }
      : {}),
    // Only the in-session server's own facts, frozen again so no handler can change them (S2).
    ...(supplied.mcpServer === 'in-session' && supplied.sessionTurnFacts
      ? { sessionTurnFacts: Object.freeze({ ...supplied.sessionTurnFacts }) }
      : {}),
    ...(supplied.request ? { request: supplied.request } : {}),
    ...(supplied.serverPrincipal ? { serverPrincipal: supplied.serverPrincipal } : {}),
    // Every chat read inside the handler meets the caller's seats (`readerFor`).
    ...(supplied.seatScope ? { seatScope: supplied.seatScope } : {}),
    ...(supplied.mcpServer ? { mcpServer: supplied.mcpServer } : {}),
    ...(supplied.signal ? { signal: supplied.signal } : {}),
    ...(supplied.subCall ? { subCall: supplied.subCall } : {}),
    ...(supplied.subCallOf ? { subCallOf: supplied.subCallOf } : {}),
    ...(supplied.connectorAgentId ? { connectorAgentId: supplied.connectorAgentId } : {}),
    ...(supplied.connectorSurface ? { connectorSurface: supplied.connectorSurface } : {}),
    ...(supplied.auditSurface ? { auditSurface: supplied.auditSurface } : {}),
    ...callerContext(supplied),
    ...roomAuthorContext(supplied),
    ...roomCallerContext(supplied),
    ...callerBindingContext(supplied),
    ...httpAnswerContext(supplied),
    ...documentActorContext(supplied),
  };
}

/**
 * How `runAsAgent` scopes a call's audit rows: in-session when it came through the in-session
 * server, and the door it came through when that was not the MCP tools. A capability behind the
 * `agent-shell` bar is always the shell's door (`flow-cli`, DOR-5645), so every row its call
 * writes, the gate's and the inner call's included, says so.
 *
 * @param supplied - What the door handed `registry.invoke`.
 * @param capability - The capability being invoked.
 */
export function agentScope(
  supplied: CapabilityInvocationContext,
  capability: Pick<CapabilityDefinition, 'surfaces'>
) {
  const surface =
    supplied.auditSurface ??
    (capability.surfaces.http?.callerBar === 'agent-shell' ? ('flow-cli' as const) : undefined);
  // A call from an agent computer names it on every row it writes (W12).
  const computer = wireComputerOf(supplied);
  return {
    inSession: supplied.mcpServer === 'in-session',
    ...(surface ? { surface } : {}),
    ...(computer ? { viaComputer: { via: 'computer' as const, hostId: computer.hostId } } : {}),
  };
}
