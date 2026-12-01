/**
 * Which mini apps may read which connected apps (DOR-3547). No approve here:
 * a yes is given only on its own page, outside the app. Both go through the
 * generated API client (DOR-5473).
 *
 * @module shared/lib/transport/mini-app-access-methods
 */
import type {
  MiniAppAccessList,
  MiniAppAccessRevokeResponse,
} from '@dorkos/shared/mini-app-access-schemas';
import { createTransportApiClient } from './api-client';

/** Create the mini app access methods bound to a base URL. */
export function createMiniAppAccessMethods(baseUrl: string) {
  const api = createTransportApiClient(baseUrl);
  return {
    // A capability on the mount (DOR-4978), person-only: it never waits on an approval.
    async getMiniAppAccess(): Promise<MiniAppAccessList> {
      return (await api.call('connectors.list_mini_app_access', {})) as MiniAppAccessList;
    },

    async revokeMiniAppAccess(approvalId: string): Promise<MiniAppAccessRevokeResponse> {
      return (await api.call('connectors.revoke_mini_app_access', {
        path: { approvalId },
      })) as MiniAppAccessRevokeResponse;
    },
  };
}
