/**
 * HTTP implementation of Settings → Backups (DOR-4253), through the generated
 * API client (DOR-5473).
 */
import type { Transport } from '@dorkos/shared/transport';
import type { BackupCopiesResponse, BackupMoveResponse } from '@dorkos/shared/transport-backups';
import { createTransportApiClient } from './api-client';

/** A Move copies a whole database and checks it, so it may outlast the usual timeout. */
const MOVE_TIMEOUT_MS = 10 * 60_000;

/** Bind the backup list, Remove and Move to this server. */
export function createBackupsMethods(
  baseUrl: string
): Pick<Transport, 'listBackups' | 'removeBackup' | 'moveBackup'> {
  const api = createTransportApiClient(baseUrl);
  const moveApi = createTransportApiClient(baseUrl, MOVE_TIMEOUT_MS);
  return {
    async listBackups(): Promise<BackupCopiesResponse> {
      // An observe read behind the person bar: it never answers `202 approval_required`.
      return (await api.call('config.list_backups', {})) as BackupCopiesResponse;
    },
    async removeBackup(name: string): Promise<void> {
      await api.call('config.remove_backup', { path: { name } });
    },
    async moveBackup(name: string, destination: string): Promise<BackupMoveResponse> {
      // The person's own write: it never answers `202 approval_required`.
      const call = { path: { name }, body: { destination } };
      return (await moveApi.call('config.move_backup', call)) as BackupMoveResponse;
    },
  };
}
