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
 * dropped here, and so do the room author beside it ({@link roomAuthorContext})
 * and a verified agent's binding ({@link callerBindingContext}).
 *
 * @module services/core/capabilities/context/surface
 */
import type { CapabilityInvocationContext } from '../registry.js';
import { callerContext } from './caller.js';
import { roomAuthorContext } from './room-author.js';
import { callerBindingContext } from './caller-binding.js';
import { sessionAccountFacts } from '../../member-checks/member-directory.js';

/**
 * The surface's half of the handler context.
 *
 * @param supplied - What the door handed `registry.invoke`.
 */
export function surfaceContext(supplied: CapabilityInvocationContext) {
  return {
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
    ...(supplied.mcpServer ? { mcpServer: supplied.mcpServer } : {}),
    ...(supplied.signal ? { signal: supplied.signal } : {}),
    ...(supplied.connectorAgentId ? { connectorAgentId: supplied.connectorAgentId } : {}),
    ...(supplied.connectorSurface ? { connectorSurface: supplied.connectorSurface } : {}),
    ...callerContext(supplied),
    ...roomAuthorContext(supplied),
    ...callerBindingContext(supplied),
  };
}
