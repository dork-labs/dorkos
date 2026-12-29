/**
 * Asks the real permission and tier gates what a turn may do, for tests over real turns.
 *
 * @module services/heartbeats/marked-file/__tests__/send-answer
 */
import { gateViewOf } from '../../../core/capabilities/declarations/gate-action.js';
import { resolveCallPermission } from '../../../core/capabilities/permission-enforcement.js';
import { enforceCapabilityTier } from '../../../core/capabilities/tier-enforcement.js';
import { composeCapabilityRegistryForDocs } from '../../../core/self-description/dorkos-registry.js';

/** The agent a call comes from. */
export interface CallingAgent {
  agentPath: string;
  displayName: string;
  createdAt: string;
}

/**
 * What the real gates answer a turn's call that sends something out, right now.
 *
 * @param identity - The agent whose turn it is.
 * @param sessionId - Its chat.
 */
export async function sendAnswer(identity: CallingAgent, sessionId: string): Promise<string> {
  const capability = composeCapabilityRegistryForDocs().capabilities.find(
    (one) => one.id === 'connectors.execute_write'
  )!;
  const action = gateViewOf(capability);
  const permission = await resolveCallPermission({ action, identity, sessionId, input: {} });
  const answer = enforceCapabilityTier({
    action,
    input: {},
    permission,
    identity,
    requestingSession: { sessionId },
    retryChannel: 'mcp-argument',
  });
  // A heartbeat has nobody to answer a card, so what would ask is held back and says why.
  const heldBack =
    answer.outcome === 'denied' && JSON.stringify(answer).includes("words DorkOS can't vouch for");
  return heldBack ? 'held for outside text' : answer.outcome;
}
