/**
 * Remote access Transport methods factory (DOR-2086): the one report every
 * remote-access surface reads, and the person's actions on DorkOS managed
 * remote access, under `/api/remote-access`. Every write answers with the full
 * report. The person's own ngrok tunnel keeps `startTunnel`/`stopTunnel` in
 * `system-methods.ts`. Documented calls go through the generated API client
 * (DOR-5473).
 *
 * @module shared/lib/transport/remote-access-methods
 */
import type { LanAccessStatus, RemoteAccessReport } from '@dorkos/shared/types';
import type { RemoteAccessMode } from '@dorkos/shared/config-schema';
import { createTransportApiClient } from './api-client';

/**
 * Create the remote access methods bound to a base URL.
 *
 * @param baseUrl - The API base, e.g. `/api`.
 */
export function createRemoteAccessMethods(baseUrl: string) {
  const api = createTransportApiClient(baseUrl);
  return {
    async getRemoteAccessReport(): Promise<RemoteAccessReport> {
      return (await api.call('remote-access.report', {})) as RemoteAccessReport;
    },

    async startRemoteEnrolment(): Promise<RemoteAccessReport> {
      return (await api.call('remoteAccess.createEnrolment', {})) as RemoteAccessReport;
    },

    async setRemoteAccessMode(mode: RemoteAccessMode): Promise<RemoteAccessReport> {
      const answer = await api.call('remoteAccess.createMode', { body: { mode } });
      // The document does not describe this answer yet, so the cast keeps today's type.
      return answer as RemoteAccessReport;
    },

    async closeRemoteAccess(): Promise<RemoteAccessReport> {
      return (await api.call('remoteAccess.createClosures', {})) as RemoteAccessReport;
    },

    async withdrawRemoteAccess(): Promise<RemoteAccessReport> {
      return (await api.call('remoteAccess.createWithdraw', {})) as RemoteAccessReport;
    },

    async getLanAccess(): Promise<LanAccessStatus> {
      const answer = await api.call('lan-access.status', {});
      // The document does not describe this answer yet, so the cast keeps today's type.
      return answer as LanAccessStatus;
    },

    async setLanAccess(enabled: boolean): Promise<LanAccessStatus> {
      const answer = await api.call('lanAccess.create', { body: { enabled } });
      // The document does not describe this answer yet, so the cast keeps today's type.
      return answer as LanAccessStatus;
    },
  };
}
