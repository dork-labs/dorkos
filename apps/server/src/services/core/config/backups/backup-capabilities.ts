/**
 * Settings → Backups' list, Remove and Move as the capabilities the mount serves on
 * `GET /api/config/backups`, `DELETE /api/config/backups/{name}` and
 * `PATCH /api/config/backups/{name}` (DOR-4253, DOR-4978): the same answers and refusals the hand
 * routes had.
 *
 * **A person here only** (`http.callerBar: 'person-at-this-computer'`,
 * `lib/http/person-at-this-computer-bar.ts`): the one decision the hand route ran
 * (`requirePersonAtThisComputer`), answered `403 person_only` or `403 operator_only` in the
 * Backups routes' own sentences ({@link BACKUPS_BAR_COPY}), before the input is read, on the REST
 * path and on `/invoke` alike. Below the mount a call has no pass and is refused `person_only`.
 * There is no MCP tool.
 *
 * **Remove and Move ask nothing more**, as on the hand routes: the person pressed the button, and
 * each only ever acts on a copy a DorkOS writer made, re-checked right before it goes
 * (`@dorkos/db`'s `backup-copies`). A name of the wrong shape is answered as a copy that is not
 * there, before the body is read.
 *
 * @module services/core/config/backups/backup-capabilities
 */
import type { PersonAtThisComputerCopy } from '@dorkos/shared/capabilities';
import { z } from 'zod';

import {
  CapabilityToolError,
  defineCapability,
  ownRefusals,
} from '../../capabilities/capability-definition.js';
import {
  logUnexpectedFailure,
  UNEXPECTED_FAILURE,
} from '../../../../lib/http/unexpected-failure.js';
import {
  listDatabaseBackups,
  type BackupMoveRefusal,
  type DestinationRefusal,
  type removeOlderDatabaseBackup,
} from '../database-backups.js';
import { BACKUP_COPY_REFUSALS, BackupNameSchema } from './backup-refusals.js';

/** What the Backups bar says. */
const BACKUPS_BAR_COPY: PersonAtThisComputerCopy = {
  personOnly: 'Only you can do this, from DorkOS.',
  notHere: 'Do this on the computer DorkOS runs on.',
};

const BackupCopySchema = z
  .object({
    name: z.string().describe('The file name inside the backup folder; the id every action takes.'),
    kind: z.enum(['daily', 'pre-upgrade']).describe('What the copy was taken for.'),
    managed: z.boolean().describe('True for `dork-auto-` copies, which DorkOS prunes on its own.'),
    sizeBytes: z.number().int().nonnegative(),
    createdAt: z.string().describe('When the copy was taken, from its name (ISO 8601, UTC).'),
    busy: z.boolean().describe('A write is in progress next to it, so it cannot be acted on now.'),
  })
  .openapi('BackupCopy');

const BackupListSchema = z
  .object({
    folder: z.string().describe('The backup folder, `<data dir>/backups`.'),
    copies: z.array(BackupCopySchema).describe('Newest first.'),
    totalBytes: z.number().int().nonnegative(),
  })
  .openapi('BackupList');

/** `config.list_backups`: the database copies on this computer, for Settings → Backups. */
export const listBackupsCapability = defineCapability({
  id: 'config.list_backups',
  title: 'List the database backup copies on this computer',
  description:
    'Every copy a DorkOS writer made in `<data dir>/backups`: daily and before-update copies, ' +
    'both the `dork-auto-` ones DorkOS prunes and older `dork-` ones it never touches. Only ' +
    'regular files with a writer’s name are listed; symbolic links never are. Person-only: a ' +
    'caller naming itself an agent, an approval token, a program credential, another site, or a ' +
    'request from another computer (except the owner over an encrypted link) is refused ' +
    'before anything is read. There is no MCP tool for this.',
  tier: 'observe',
  area: null,
  areaNote: 'the person’s own backup copies; agents never list them',
  input: z.object({}),
  output: BackupListSchema,
  surfaces: {
    http: {
      method: 'get',
      path: '/api/config/backups',
      audience: 'person',
      callerBar: 'person-at-this-computer',
      personAtThisComputerCopy: BACKUPS_BAR_COPY,
    },
  },
  invoke: async () => listDatabaseBackups(),
});

/** What Remove refuses with, word for word as the hand route said it. */
const removeRefusals = ownRefusals({
  BACKUP_NOT_FOUND: {
    status: 404,
    ...BACKUP_COPY_REFUSALS.not_found,
    when: 'no older copy has that name',
  },
  BACKUP_MANAGED: {
    status: 409,
    ...BACKUP_COPY_REFUSALS.managed,
    when: 'DorkOS prunes this copy itself',
  },
  BACKUP_BUSY: {
    status: 409,
    ...BACKUP_COPY_REFUSALS.busy,
    when: 'a write is in progress next to it',
  },
  BACKUP_CHANGED: {
    status: 412,
    ...BACKUP_COPY_REFUSALS.changed,
    when: 'it changed since the list was read',
  },
  ...UNEXPECTED_FAILURE,
});

/** Which refusal each answer from the backup folder is. */
const REMOVE_REFUSAL = {
  not_found: 'BACKUP_NOT_FOUND',
  managed: 'BACKUP_MANAGED',
  busy: 'BACKUP_BUSY',
  changed: 'BACKUP_CHANGED',
} as const;

/** What acts on one older copy, and records it in the audit trail once it is done. */
export interface BackupActions {
  /** Delete one copy by its file name. */
  readonly remove: typeof removeOlderDatabaseBackup;
  /**
   * Copy one copy to a folder, check it there, then delete the original.
   *
   * @param name - The copy's file name, already checked for shape.
   * @param destination - The folder as the person named it.
   */
  readonly move: (
    name: string,
    destination: string
  ) => Promise<
    | { readonly destinationPath: string }
    | { readonly refused: BackupMoveRefusal | DestinationRefusal }
  >;
}

/** The running server's actions, installed by `routes/config-backups.ts`. */
let actions: BackupActions | undefined;

/**
 * Install the running server's way to remove and move a copy. The app installs it as it is built,
 * as the tunnel routes do the close, so this folder does not import the audit trail.
 *
 * @param next - Acts on one copy and records it.
 */
export function setBackupActions(next: BackupActions): void {
  actions = next;
}

/** The installed actions. */
function backupActions(): BackupActions {
  if (!actions) throw new Error('The app has not installed what acts on a backup yet.');
  return actions;
}

/** `config.remove_backup`: delete one older database copy, for Settings → Backups. */
export const removeBackupCapability = defineCapability({
  id: 'config.remove_backup',
  title: 'Remove an older database backup copy',
  description:
    'Deletes one older `dork-` copy. The file is re-checked right before it is deleted: a ' +
    'regular file in the real backup folder, unchanged, with no write in progress. Person-only: ' +
    'a caller naming itself an agent, an approval token, a program credential, another site, or ' +
    'a request from another computer (except the owner over an encrypted link) is refused ' +
    'before anything is read. There is no MCP tool for this.',
  tier: 'act',
  area: null,
  areaNote: 'the person’s own backup copies; agents never remove them',
  input: z.object({ name: z.string().describe('A listed copy’s file name.') }),
  output: z.object({ success: z.literal(true) }),
  surfaces: {
    http: {
      method: 'delete',
      path: '/api/config/backups/{name}',
      audience: 'person',
      callerBar: 'person-at-this-computer',
      personAtThisComputerCopy: BACKUPS_BAR_COPY,
    },
  },
  httpErrors: removeRefusals.httpErrors,
  invoke: async (_deps, input) => {
    const name = BackupNameSchema.safeParse(input.name);
    if (!name.success) throw removeRefusals.refuse('BACKUP_NOT_FOUND');
    let result: ReturnType<BackupActions['remove']>;
    try {
      result = backupActions().remove(name.data);
    } catch (err) {
      logUnexpectedFailure('config.remove_backup', err);
      throw removeRefusals.refuse('UNEXPECTED_FAILURE');
    }
    if (result !== 'removed') throw removeRefusals.refuse(REMOVE_REFUSAL[result]);
    return { success: true as const };
  },
});

/** What Move refuses with, word for word as the hand route said it; the full disk is apart. */
const moveRefusals = ownRefusals({
  MOVE_DESTINATION_INVALID: {
    status: 400,
    code: 'invalid_request',
    detail: 'Pick a folder that exists.',
    when: 'the body names no folder, or one that does not exist',
  },
  MOVE_DESTINATION_OUTSIDE: {
    status: 400,
    code: 'invalid_request',
    detail: 'Pick a folder DorkOS can reach, or one on an external drive.',
    when: 'the folder is neither inside the directory boundary nor on an external drive',
  },
  MOVE_DESTINATION_IN_DATA_FOLDER: {
    status: 400,
    code: 'invalid_request',
    detail: 'Pick a folder outside DorkOS’s data folder.',
    when: 'the folder is the data folder or inside it',
  },
  MOVE_DESTINATION_IS_BACKUPS: {
    status: 400,
    code: 'invalid_request',
    detail: 'Pick a folder outside the backups folder.',
    when: 'the folder is the backup folder',
  },
  MOVE_DESTINATION_NOT_WRITABLE: {
    status: 403,
    code: 'forbidden',
    detail: 'DorkOS can’t write to that folder. The original stays.',
    when: 'DorkOS cannot write to the folder',
  },
  BACKUP_NOT_FOUND: {
    status: 404,
    ...BACKUP_COPY_REFUSALS.not_found,
    when: 'no older copy has that name',
  },
  BACKUP_MANAGED: {
    status: 409,
    ...BACKUP_COPY_REFUSALS.managed,
    when: 'DorkOS prunes this copy itself',
  },
  BACKUP_BUSY: {
    status: 409,
    ...BACKUP_COPY_REFUSALS.busy,
    when: 'a write is in progress next to it',
  },
  MOVE_DESTINATION_EXISTS: {
    status: 409,
    code: 'conflict',
    detail: 'That folder already has a file with this name.',
    when: 'the folder already has a file of that name',
  },
  MOVE_COPY_FAILED: {
    status: 409,
    code: 'conflict',
    detail: 'The copy couldn’t be written there. The original stays.',
    when: 'the copy could not be written',
  },
  MOVE_VERIFY_FAILED: {
    status: 409,
    code: 'conflict',
    detail: 'The copy didn’t check out, so the original stays. You can still remove it.',
    when: 'the copy failed its check',
  },
  BACKUP_CHANGED: {
    status: 412,
    ...BACKUP_COPY_REFUSALS.changed,
    when: 'it changed since the list was read',
  },
  ...UNEXPECTED_FAILURE,
});

/** The refusal for a full disk: the server's to report, at the status HTTP names for it. */
const DISK_FULL = {
  status: 507,
  code: 'internal_error',
  detail: 'That disk is full. The original stays.',
} as const;

/** Which refusal each answer from the move is; a full disk is {@link DISK_FULL}. */
const MOVE_REFUSAL = {
  destination_invalid: 'MOVE_DESTINATION_INVALID',
  destination_outside: 'MOVE_DESTINATION_OUTSIDE',
  destination_in_data_folder: 'MOVE_DESTINATION_IN_DATA_FOLDER',
  destination_is_backups: 'MOVE_DESTINATION_IS_BACKUPS',
  destination_not_writable: 'MOVE_DESTINATION_NOT_WRITABLE',
  destination_exists: 'MOVE_DESTINATION_EXISTS',
  not_found: 'BACKUP_NOT_FOUND',
  managed: 'BACKUP_MANAGED',
  busy: 'BACKUP_BUSY',
  changed: 'BACKUP_CHANGED',
  copy_failed: 'MOVE_COPY_FAILED',
  verify_failed: 'MOVE_VERIFY_FAILED',
} as const satisfies Record<
  Exclude<BackupMoveRefusal | DestinationRefusal, 'destination_full'>,
  string
>;

/** The body of a Move. */
const MoveBackupRequestSchema = z
  .object({
    destination: z.string().min(1).max(4096).describe('An existing absolute folder.'),
  })
  .strict();

/** `config.move_backup`: move one older database copy to a folder, for Settings → Backups. */
export const moveBackupCapability = defineCapability({
  id: 'config.move_backup',
  title: 'Move an older backup copy to another folder',
  description:
    'Copies one older `dork-` copy into an existing folder inside the directory boundary or ' +
    'on an external drive (`/Volumes/<drive>/…`), never the data folder. The destination is ' +
    'resolved once to its real path, so a link is followed and every check reads the folder ' +
    'written to. Nothing there is overwritten. The copy must match in size and pass SQLite’s ' +
    '`integrity_check`; only then is the original removed, and only if unchanged. A failed ' +
    'check deletes the new file and keeps the original. Person-only: a caller naming itself an ' +
    'agent, an approval token, a program credential, another site, or a request from another ' +
    'computer (except the owner over an encrypted link) is refused before anything is read. ' +
    'There is no MCP tool for this.',
  tier: 'act',
  area: null,
  areaNote: 'the person’s own backup copies; agents never move them',
  input: z.object({
    name: z.string().describe('A listed copy’s file name.'),
    // As sent: read through `MoveBackupRequestSchema` after the name.
    move: z.unknown().optional(),
  }),
  httpBody: MoveBackupRequestSchema,
  output: z.object({ destinationPath: z.string() }),
  surfaces: {
    http: {
      method: 'patch',
      path: '/api/config/backups/{name}',
      audience: 'person',
      callerBar: 'person-at-this-computer',
      personAtThisComputerCopy: BACKUPS_BAR_COPY,
      bodyField: 'move',
    },
  },
  httpErrors: {
    ...moveRefusals.httpErrors,
    507: {
      description: '`internal_error`: the destination’s disk is full. The original stays.',
      rebuilds: { MOVE_DISK_FULL: () => DISK_FULL },
    },
  },
  invoke: async (_deps, input) => {
    const name = BackupNameSchema.safeParse(input.name);
    if (!name.success) throw moveRefusals.refuse('BACKUP_NOT_FOUND');
    const body = MoveBackupRequestSchema.safeParse(input.move);
    if (!body.success) throw moveRefusals.refuse('MOVE_DESTINATION_INVALID');
    let result: Awaited<ReturnType<BackupActions['move']>>;
    try {
      result = await backupActions().move(name.data, body.data.destination);
    } catch (err) {
      logUnexpectedFailure('config.move_backup', err);
      throw moveRefusals.refuse('UNEXPECTED_FAILURE');
    }
    if (!('refused' in result)) return { destinationPath: result.destinationPath };
    if (result.refused === 'destination_full') {
      throw new CapabilityToolError({ code: 'MOVE_DISK_FULL', error: DISK_FULL.detail });
    }
    throw moveRefusals.refuse(MOVE_REFUSAL[result.refused]);
  },
});
