/**
 * Send-policy Transport method factory (spec `send-to-an-agent` §10.1, DOR-5314).
 *
 * The app's side of `/api/agents/{agentId}/send-policy`, through the generated
 * API client: who may send to one agent directly, read and replaced whole.
 *
 * @module shared/lib/transport/send-policy-methods
 */
import type { AgentSendPolicy, AgentSendPolicyView } from '@dorkos/shared/send-policy-schemas';
import { createTransportApiClient } from './api-client';

/**
 * Create the send-policy methods bound to a base URL.
 *
 * @param baseUrl - Server base URL (already includes `/api`).
 */
export function createSendPolicyMethods(baseUrl: string) {
  const api = createTransportApiClient(baseUrl);
  return {
    async getAgentSendPolicy(agentId: string): Promise<AgentSendPolicyView> {
      const answer = await api.call('agent.get_send_policy', { path: { agentId } });
      return answer as AgentSendPolicyView;
    },

    async setAgentSendPolicy(
      agentId: string,
      policy: AgentSendPolicy
    ): Promise<AgentSendPolicyView> {
      const answer = await api.call('agent.set_send_policy', {
        path: { agentId },
        body: { policy },
      });
      return answer as AgentSendPolicyView;
    },
  };
}
