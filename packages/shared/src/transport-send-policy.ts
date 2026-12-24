/**
 * The send-policy slice of the {@link Transport} port (spec `send-to-an-agent`
 * §10.1, DOR-5314): who may send to one agent directly, read and replaced
 * whole by its owner from the agent's settings.
 *
 * @module shared/transport-send-policy
 */
import type { AgentSendPolicy, AgentSendPolicyView } from './send-policy-schemas.js';

/** The send-policy methods every Transport implements. */
export interface SendPolicyTransport {
  /**
   * Who may send to an agent directly; the default policy when nobody set one.
   *
   * @param agentId - The agent's mesh id.
   */
  getAgentSendPolicy(agentId: string): Promise<AgentSendPolicyView>;

  /**
   * Replace an agent's send policy whole.
   *
   * @param agentId - The agent's mesh id.
   * @param policy - The whole new policy.
   */
  setAgentSendPolicy(agentId: string, policy: AgentSendPolicy): Promise<AgentSendPolicyView>;
}
