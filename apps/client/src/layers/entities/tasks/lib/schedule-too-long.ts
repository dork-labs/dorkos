import {
  cronFitsCap,
  TASK_CRON_TOO_LONG_IN_FILE,
  TASK_CRON_TOO_LONG_OWN,
} from '@dorkos/shared/task-cron';

/**
 * The note a schedule's row shows when its cron is over the length cap, or
 * `null` when it is not.
 *
 * Two ways a row gets here, both from before the cap, and both silent without
 * this note. A SKILL.md with a longer cron parks on its next sync with
 * {@link TASK_CRON_TOO_LONG_IN_FILE}, switched off, and an off file row draws
 * no approval card, so its park reason would show nowhere. A row still holding
 * the long cron (a person's own timing, or a file not yet re-synced) stays as
 * it is, and the scheduler declines to start it. Every task has a file, so the
 * fix is in the file unless the timing is the person's own (a package's
 * schedule they re-timed in the app).
 *
 * @param task - The fields of a task this reads.
 */
export function scheduleTooLongNote(task: {
  cron: string | null;
  status: string;
  reason?: string | null;
  reasonSource?: string | null;
  timingOverridden?: boolean;
}): string | null {
  if (
    task.status !== 'active' &&
    task.reasonSource === 'dorkos' &&
    task.reason === TASK_CRON_TOO_LONG_IN_FILE
  ) {
    return TASK_CRON_TOO_LONG_IN_FILE;
  }
  if (task.cron === null || cronFitsCap(task.cron)) return null;
  return task.timingOverridden ? TASK_CRON_TOO_LONG_OWN : TASK_CRON_TOO_LONG_IN_FILE;
}
