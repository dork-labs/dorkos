/**
 * The Transport methods for the agents a person lets change issues in a connected app without
 * asking (DOR-5645), through the generated API client. Person-only doors.
 *
 * @module shared/lib/transport/connector-agent-allowance-methods
 */
import type {
  ConnectorAgentAllowanceChange,
  ConnectorAgentAllowancePage,
  ConnectorAgentAllowanceRequest,
  ConnectorAllowanceTeams,
} from '@dorkos/shared/connector-agent-allowance-schemas';
import { PAGE_LIMIT_MAX } from '@dorkos/shared/paging';
import { createTransportApiClient } from './api-client';

/**
 * The methods.
 *
 * @param baseUrl - The API's base URL.
 */
export function createConnectorAgentAllowanceMethods(baseUrl: string) {
  const api = createTransportApiClient(baseUrl);
  return {
    async listConnectorAgentAllowances(
      connectionId: string,
      cursor?: string
    ): Promise<ConnectorAgentAllowancePage> {
      return (await api.call('connectors.list_agent_allowances', {
        path: { connectionId },
        query: { cursor },
      })) as ConnectorAgentAllowancePage;
    },

    // Held for "Confirm it's you" by the app window's fetch, so this resolves only once the
    // owner confirms (or rejects if they don't).
    async allowConnectorAgentWrites(
      connectionId: string,
      agentId: string,
      request: ConnectorAgentAllowanceRequest
    ): Promise<ConnectorAgentAllowanceChange> {
      return (await api.call('connectors.allow_agent_writes', {
        path: { connectionId, agentId },
        body: request,
      })) as ConnectorAgentAllowanceChange;
    },

    // The person's team picker: the server reads the app as this agent would.
    async listConnectorAllowanceTeams(
      connectionId: string,
      agentId: string,
      cursor?: string
    ): Promise<ConnectorAllowanceTeams> {
      return (await api.call('connectors.list_allowance_teams', {
        path: { connectionId, agentId },
        query: { cursor, limit: PAGE_LIMIT_MAX },
      })) as ConnectorAllowanceTeams;
    },

    // Only takes the yes back, so it answers at once: the one-click undo.
    async stopConnectorAgentAllowance(
      connectionId: string,
      agentId: string
    ): Promise<ConnectorAgentAllowanceChange> {
      return (await api.call('connectors.stop_agent_allowance', {
        path: { connectionId, agentId },
      })) as ConnectorAgentAllowanceChange;
    },
  };
}
