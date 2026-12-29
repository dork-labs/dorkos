/**
 * What Settings → Backups' Remove and Move run (DOR-4253), handed to `config.remove_backup` and
 * `config.move_backup` on the capability mount as the app is built (DOR-4978;
 * `services/core/config/backups/backup-capabilities.ts`, which also says who may ask).
 *
 * A copy is named by its file name only; `@dorkos/db`'s `backup-copies` decides which names a
 * writer produced and re-checks the file right before it acts. A Move's destination must sit
 * inside this computer's directory boundary or on an external drive, and never in the data folder.
 * Each finished action is recorded in the audit trail.
 *
 * @module routes/config-backups
 */
import { setBackupActions } from '../services/core/config/backups/backup-capabilities.js';
import { expandTilde } from '../lib/boundary.js';
import { recordAudit } from '../services/record/audit/audit-trail.js';
import {
  backupsDir,
  moveOlderDatabaseBackup,
  removeOlderDatabaseBackup,
  resolveBackupDestination,
} from '../services/core/config/database-backups.js';

/** Record a person's action on one copy; a Move says where it went. */
function audit(name: string, movedTo?: string): void {
  recordAudit({
    action: movedTo ? 'backups.copy.move' : 'backups.copy.remove',
    operation: 'remove',
    summary: movedTo ? 'Moved an older backup' : 'Removed an older backup',
    outcome: 'ok',
    source: { surface: 'app' },
    target: { type: 'backup', id: name },
    ...(movedTo ? { change: [{ field: 'location', before: backupsDir(), after: movedTo }] } : {}),
  });
}

/** Options for {@link installBackupActions}. */
export interface BackupActionsOptions {
  /** Where external drives are mounted; `/Volumes` (macOS). A test points it at a temp folder. */
  volumesRoot?: string;
}

/**
 * Hand the capability mount what removes and moves an older copy.
 *
 * @param options - See {@link BackupActionsOptions}.
 */
export function installBackupActions(options: BackupActionsOptions = {}): void {
  const volumesRoot = options.volumesRoot ?? '/Volumes';
  setBackupActions({
    remove: (name) => {
      const result = removeOlderDatabaseBackup(name);
      if (result === 'removed') audit(name);
      return result;
    },
    move: async (name, asked) => {
      const destination = resolveBackupDestination(expandTilde(asked), volumesRoot);
      if ('refused' in destination) return destination;
      const result = await moveOlderDatabaseBackup(name, destination.folder);
      if (result.status !== 'moved') return { refused: result.status };
      audit(name, result.destinationPath);
      return { destinationPath: result.destinationPath };
    },
  });
}
