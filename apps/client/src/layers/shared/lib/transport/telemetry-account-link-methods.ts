/**
 * The account-link Transport method factory (DOR-5723).
 *
 * The app's side of `PUT /api/telemetry-account-link`. Turning it on is held
 * for "Confirm it's you"; the generated API client waits on the sheet.
 *
 * @module shared/lib/transport/telemetry-account-link-methods
 */
import type { TelemetryAccountLink } from '@dorkos/shared/telemetry-account-link';
import { createTransportApiClient } from './api-client';

/**
 * Create the account-link method bound to a base URL.
 *
 * @param baseUrl - Server base URL (already includes `/api`).
 */
export function createTelemetryAccountLinkMethods(baseUrl: string) {
  const api = createTransportApiClient(baseUrl);
  return {
    async getTelemetryAccountLink(): Promise<TelemetryAccountLink> {
      return (await api.call('telemetry.account_link', {})) as TelemetryAccountLink;
    },

    async setTelemetryAccountLink(on: boolean): Promise<TelemetryAccountLink> {
      return (await api.call('telemetry.set_account_link', {
        body: { on },
      })) as TelemetryAccountLink;
    },
  };
}
