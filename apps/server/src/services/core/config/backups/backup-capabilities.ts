/**
 * Settings → Backups' list as the capability the mount serves on `GET /api/config/backups`
 * (DOR-4253, DOR-4978): the same answer and refusals the hand route had.
 *
 * **A person here only** (`http.callerBar: 'person-at-this-computer'`,
 * `lib/http/person-at-this-computer-bar.ts`): the one decision the hand route ran
 * (`requirePersonAtThisComputer`), answered `403 person_only` or `403 operator_only` in the
 * Backups routes' own sentences ({@link BACKUPS_BAR_COPY}), before the input is read, on the REST
 * path and on `/invoke` alike. The Remove and Move hand routes call the same function with the
 * same sentences. Below the mount a call has no pass and is refused `person_only`. There is no MCP
 * tool.
 *
 * @module services/core/config/backups/backup-capabilities
 */
import type { PersonAtThisComputerCopy } from '@dorkos/shared/capabilities';
import { z } from 'zod';

import { defineCapability } from '../../capabilities/capability-definition.js';
import { listDatabaseBackups } from '../database-backups.js';

/** What the Backups bar says, on the mount and on the hand routes that stay. */
export const BACKUPS_BAR_COPY: PersonAtThisComputerCopy = {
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
    'request from another computer (except the owner over an encrypted connection) is refused ' +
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
