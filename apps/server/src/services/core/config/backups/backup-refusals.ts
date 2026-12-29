/**
 * What acting on one older backup copy shares (DOR-4253): the shape of a copy's name, and the
 * refusals both Remove and Move give (`config.remove_backup`, `config.move_backup`,
 * `backup-capabilities.ts`).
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
