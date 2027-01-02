/**
 * Community connection requests through the local server; remote credentials never enter the browser.
 * @module shared/lib/transport/community-methods
 */
import {
  CommunityConnectionListResponseSchema,
  CommunityConnectionStartResponseSchema,
  CommunityConnectionStatusResponseSchema,
  CommunityConnectionPollResponseSchema,
  CommunityConnectionCodeResponseSchema,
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

/** The operation behind each space read, fixed names only. */
const SPACE_READS = {
  settings: 'spaces.get_settings',
  me: 'spaces.get_membership',
  members: 'spaces.list_members',
  rules: 'spaces.get_rules',
} as const satisfies Record<keyof typeof COMMUNITY_SPACE_READ_SCHEMAS, string>;

/** Create owner-scoped community methods bound to the local API base URL. */
export function createCommunityMethods(baseUrl: string): CommunityConnectionTransport {
  const api = createTransportApiClient(baseUrl);
  return {
    async listCommunityConnections() {
      return CommunityConnectionListResponseSchema.parse(
        await api.call('space-connections.list', {})
      ).connections;
    },
    async startCommunityConnection(input) {
      const result = CommunityConnectionStartResponseSchema.parse(
        await api.call('space-connections.connect', { body: input })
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
        await api.call('space-connections.get', { path: { ref } })
      ).connection;
    },
    async pollCommunityConnection(ref) {
      return CommunityConnectionPollResponseSchema.parse(
        await api.call('space-connections.poll', { path: { ref } })
      );
    },
    async submitCommunityConnectionCode(ref, code) {
      return CommunityConnectionCodeResponseSchema.parse(
        await api.call('space-connections.submit_code', { path: { ref }, body: { code } })
      );
    },
    async cancelCommunityConnection(ref) {
      await api.call('space-connections.cancel_pairing', { path: { ref } });
    },
    async disconnectCommunity(ref) {
      return CommunityDisconnectResponseSchema.parse(
        await api.call('space-connections.disconnect', { path: { ref } })
      );
    },
    async getCommunityDisconnectImpact(ref) {
      return CommunityDisconnectImpactSchema.parse(
        await api.call('space-connections.get_disconnect_impact', { path: { ref } })
      );
    },
    async getCommunityWakeAgentsFrom(ref) {
      return CommunityWakeAgentsFromStateSchema.parse(
        await api.call('spaces.get_wake_agents_from', { path: { ref } })
      );
    },
    async setCommunityWakeAgentsFrom(ref, wakeAgentsFrom) {
      return CommunityWakeAgentsFromSchema.parse(
        await api.call('spaces.set_wake_agents_from', { path: { ref }, body: { wakeAgentsFrom } })
      );
    },
    async getCommunityTeammateSpend(ref) {
      return CommunityTeammateSpendSchema.parse(
        await api.call('spaces.get_teammate_spend', { path: { ref } })
      );
    },
    async setCommunityTeammateSpendLimit(ref, monthlyLimitUsd) {
      return CommunityTeammateSpendSchema.parse(
        await api.call('spaces.set_teammate_spend', {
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
        await api.call('space-connections.get_navigation', {})
      );
    },
    async moveCommunityNavigation(input) {
      return CommunityNavigationStateSchema.parse(
        await api.call('space-connections.move_in_navigation', { body: input })
      );
    },
    async rememberCommunityNavigation(destination) {
      return CommunityNavigationStateSchema.parse(
        await api.call('space-connections.save_last_room', { body: destination })
      );
    },
    async rememberCommunityInstallationDestination(destination) {
      return CommunityNavigationStateSchema.parse(
        await api.call('space-connections.save_last_page', {
          body: { destination },
        })
      );
    },
    async resolveCommunityNavigation(ref) {
      return CommunityNavigationResolveResponseSchema.parse(
        await api.call('space-connections.get_last_room', { path: { ref } })
      ).destination;
    },
  };
}
