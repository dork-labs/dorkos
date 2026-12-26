/**
 * What acting on one older backup copy shares, whichever door it came through (DOR-4253): the
 * shape of a copy's name, and the refusals both Remove and Move give. Remove is
 * `config.remove_backup` on the capability mount (`backup-capabilities.ts`); Move is a hand route
 * (`routes/config-backups.ts`).
 *
 * @module services/core/config/backups/backup-refusals
 */
import { z } from 'zod';

/** A listed copy's file name: no folder part, at most a sane length. */
export const BackupNameSchema = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9_.-]+$/u);

/** The refusals Remove and Move both give, each with its problem code and sentence. */
export const BACKUP_COPY_REFUSALS = {
  not_found: { code: 'not_found', detail: 'That backup is no longer there.' },
  managed: { code: 'conflict', detail: 'DorkOS removes this backup on its own.' },
  busy: { code: 'conflict', detail: 'This backup is in use, so it can’t be changed now.' },
  changed: {
    code: 'precondition_failed',
    detail: 'This backup changed. Reload the list and try again.',
  },
} as const;
