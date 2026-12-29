/**
 * Community connection requests through the local server; remote credentials never enter the browser.
 * @module shared/lib/transport/community-methods
 */
import {
  CommunityConnectionListResponseSchema,
  CommunityConnectionStartResponseSchema,
  CommunityConnectionStatusResponseSchema,
  CommunityConnectionPollResponseSchema,
  CommunityDisconnectImpactSchema,
  CommunityDisconnectResponseSchema,
  CommunityWakeAgentsFromSchema,
  CommunityWakeAgentsFromStateSchema,
  type CommunityConnectionTransport,
} from '@dorkos/shared/community-connections';
import { CommunityTeammateSpendSchema } from '@dorkos/shared/community-teammates';
import { COMMUNITY_SPACE_READ_SCHEMAS } from '@dorkos/shared/community-space-settings';
import {
  CommunityNavigationResolveResponseSchema,
  CommunityNavigationStateSchema,
} from '@dorkos/shared/community-navigation';
import { createTransportApiClient } from './api-client';
import { fetchJSON } from './http-client';

/** The operation behind each space read, fixed names only. */
const SPACE_READS = {
  settings: 'communityConnections.getSpaceSettings',
  me: 'communityConnections.getSpaceMe',
  members: 'communityConnections.getSpaceMembers',
  rules: 'communityConnections.getSpaceRules',
} as const satisfies Record<keyof typeof COMMUNITY_SPACE_READ_SCHEMAS, string>;

/** Create owner-scoped community methods bound to the local API base URL. */
export function createCommunityMethods(baseUrl: string): CommunityConnectionTransport {
  const api = createTransportApiClient(baseUrl);
  const path = (ref: string) => `/community-connections/${encodeURIComponent(ref)}`;
  return {
    async listCommunityConnections() {
      return CommunityConnectionListResponseSchema.parse(
        await api.call('communityConnections.list', {})
      ).connections;
    },
    // Stays hand-written: the API document leaves out its body (DOR-5473).
    async startCommunityConnection(input) {
      const result = CommunityConnectionStartResponseSchema.parse(
        await fetchJSON(baseUrl, '/community-connections', {
          method: 'POST',
          body: JSON.stringify(input),
        })
      );
      const approval = new URL(result.approvalUrl);
      if (
        !['https:', 'http:'].includes(approval.protocol) ||
        approval.origin !== new URL(result.connection.pinnedOrigin).origin ||
        approval.username ||
        approval.password
      ) {
        throw new Error('The space sent an approval link DorkOS couldn’t read.');
      }
      return result;
    },
    async getCommunityConnection(ref) {
      return CommunityConnectionStatusResponseSchema.parse(
        await api.call('communityConnections.get', { path: { ref } })
      ).connection;
    },
    async pollCommunityConnection(ref) {
      return CommunityConnectionPollResponseSchema.parse(
        await api.call('communityConnections.poll', { path: { ref } })
      );
    },
    async cancelCommunityConnection(ref) {
      await api.call('communityConnections.cancel', { path: { ref } });
    },
    async disconnectCommunity(ref) {
      return CommunityDisconnectResponseSchema.parse(
        await api.call('communityConnections.delete', { path: { ref } })
      );
    },
    async getCommunityDisconnectImpact(ref) {
      return CommunityDisconnectImpactSchema.parse(
        await api.call('communityConnections.getDisconnectImpact', { path: { ref } })
      );
    },
    async getCommunityWakeAgentsFrom(ref) {
      return CommunityWakeAgentsFromStateSchema.parse(
        await api.call('communityConnections.getWakeAgentsFrom', { path: { ref } })
      );
    },
    // Stays hand-written: the API document leaves out its body (DOR-5473).
    async setCommunityWakeAgentsFrom(ref, wakeAgentsFrom) {
      return CommunityWakeAgentsFromSchema.parse(
        await fetchJSON(baseUrl, `${path(ref)}/wake-agents-from`, {
          method: 'PUT',
          body: JSON.stringify({ wakeAgentsFrom }),
        })
      );
    },
    async getCommunityTeammateSpend(ref) {
      return CommunityTeammateSpendSchema.parse(
        await api.call('communityConnections.getTeammateSpend', { path: { ref } })
      );
    },
    async setCommunityTeammateSpendLimit(ref, monthlyLimitUsd) {
      return CommunityTeammateSpendSchema.parse(
        await api.call('communityConnections.updateTeammateSpend', {
          path: { ref },
          body: { monthlyLimitUsd },
        })
      );
    },
    async readCommunitySpace(ref, read) {
      // A fixed read name, never a path: the server asks the space for one fixed path per read.
      const operation: (typeof SPACE_READS)[keyof typeof SPACE_READS] = SPACE_READS[read];
      return COMMUNITY_SPACE_READ_SCHEMAS[read].parse(
        await api.call(operation, { path: { ref } })
      ) as never;
    },
    async getCommunityNavigation() {
      return CommunityNavigationStateSchema.parse(
        await api.call('communityConnections.getNavigation', {})
      );
    },
    async moveCommunityNavigation(input) {
      return CommunityNavigationStateSchema.parse(
        await api.call('communityConnections.moveNavigation', { body: input })
      );
    },
    async rememberCommunityNavigation(destination) {
      return CommunityNavigationStateSchema.parse(
        await api.call('communityConnections.updateNavigationDestination', { body: destination })
      );
    },
    async rememberCommunityInstallationDestination(destination) {
      return CommunityNavigationStateSchema.parse(
        await api.call('communityConnections.updateNavigationInstallation', {
          body: { destination },
        })
      );
    },
    async resolveCommunityNavigation(ref) {
      return CommunityNavigationResolveResponseSchema.parse(
        await api.call('communityConnections.getNavigationDestination', { path: { ref } })
      ).destination;
    },
  };
}
