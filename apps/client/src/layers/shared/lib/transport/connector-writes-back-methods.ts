/**
 * The Transport methods for a connected app's two write switches, writes back
 * (DOR-4794) and team writes, through the generated API client (DOR-5473).
 *
 * @module shared/lib/transport/connector-writes-back-methods
 */
import type {
  ConnectorTeamWritesChange,
  ConnectorTeamWritesChangeRequest,
  ConnectorTeamWritesDismiss,
  ConnectorTeamWritesDismissRequest,
  ConnectorWritesBackChange,
  ConnectorWritesBackChangeRequest,
  ConnectorWritesBackRead,
} from '@dorkos/shared/connector-exclusion-schemas';
import { createTransportApiClient } from './api-client';

/**
 * The methods.
 *
 * @param baseUrl - The API's base URL.
 */
export function createConnectorWritesBackMethods(baseUrl: string) {
  const api = createTransportApiClient(baseUrl);
  // One door, one switch per call: the answer's shape follows the field the body names.
  const put = (
    connectionId: string,
    body:
      | ConnectorWritesBackChangeRequest
      | ConnectorTeamWritesChangeRequest
      | ConnectorTeamWritesDismissRequest
  ) => api.call('connectors.set_writes_back', { path: { connectionId }, body });
  return {
    // A capability on the mount (DOR-4978), person-only: it never waits on an approval.
    async getConnectorWritesBack(connectionId: string): Promise<ConnectorWritesBackRead> {
      return (await api.call('connectors.get_writes_back', {
        path: { connectionId },
      })) as ConnectorWritesBackRead;
    },

    // Turning either on is held for "Confirm it's you" by the app window's fetch,
    // so these resolve only once the owner confirms (or reject if they don't).
    async setConnectorWritesBack(
      connectionId: string,
      change: ConnectorWritesBackChangeRequest
    ): Promise<ConnectorWritesBackChange> {
      return (await put(connectionId, change)) as ConnectorWritesBackChange;
    },

    async setConnectorTeamWrites(
      connectionId: string,
      on: boolean
    ): Promise<ConnectorTeamWritesChange> {
      return (await put(connectionId, {
        teamWritesUnasked: on,
        ...(on && { confirmsStaysInTeam: true as const }),
      })) as ConnectorTeamWritesChange;
    },

    async dismissConnectorTeamWritesOffer(
      connectionId: string
    ): Promise<ConnectorTeamWritesDismiss> {
      return (await put(connectionId, {
        dismissesTeamWritesOffer: true,
      })) as ConnectorTeamWritesDismiss;
    },
  };
}
