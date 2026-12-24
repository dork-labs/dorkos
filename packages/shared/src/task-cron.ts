/**
 * The longest cron a scheduled task may carry, and the one schema every writer
 * checks it with.
 *
 * ## Why a cap at all
 *
 * A task's cron travels inside the frame that starts a run on another computer,
 * and that frame has a size budget. Nothing bounded the cron before, so one
 * written long enough (the request limit is a megabyte) would build a frame the
 * remote start has to refuse. 256 bytes leaves every valid task's frame inside
 * that budget, and is still longer than any schedule a person writes: every
 * minute and every hour spelled out as lists (`0,1,…,59 0,1,…,23 * * *`) is
 * 237.
 *
 * ## Bytes, not characters
 *
 * The budget is in bytes, so the cap is too: `'é'` is one character and two
 * bytes. A real cron is plain ASCII, where the two agree, which is why the
 * message a person reads can say "characters".
 *
 * ## Where it is checked
 *
 * On every write: the HTTP request schemas, the `tasks_*` tool arguments, the
 * SKILL.md `schedule:` block, the package manifest, and the server's own
 * `describeScheduleProblem`. A row saved before the cap is kept as it is; the
 * scheduler declines to start it and says why in the log
 * (`TaskSchedulerService.registerTask`), and the next sync of its file parks it
 * with this message. Nothing deletes it.
 *
 * Dependency-light on purpose: `@dorkos/skills` and `@dorkos/marketplace` ship
 * to the browser and import this rather than all of `@dorkos/shared/schemas`.
 *
 * @module shared/task-cron
 */
import { z } from 'zod';

/** The most bytes (UTF-8) a scheduled task's cron may hold. */
export const TASK_CRON_MAX_BYTES = 256;

/** What a person reads when a cron is over {@link TASK_CRON_MAX_BYTES}. */
export const TASK_CRON_TOO_LONG = `Keep the schedule to ${TASK_CRON_MAX_BYTES} characters or fewer`;

const encoder = new TextEncoder();

/**
 * Whether a cron fits {@link TASK_CRON_MAX_BYTES}, counted in UTF-8 bytes.
 *
 * @param cron - The cron expression as written.
 */
export function cronFitsCap(cron: string): boolean {
  // A UTF-8 character is 1 to 4 bytes, so the length alone settles most cases
  // without encoding anything.
  if (cron.length > TASK_CRON_MAX_BYTES) return false;
  if (cron.length * 4 <= TASK_CRON_MAX_BYTES) return true;
  return encoder.encode(cron).length <= TASK_CRON_MAX_BYTES;
}

/**
 * A cron string held to {@link TASK_CRON_MAX_BYTES}. Shape only: whether it
 * means anything is croner's question, asked on the server. Add `.min(1)` where
 * an empty string is refused.
 */
export const TaskCronSchema = z.string().refine(cronFitsCap, { message: TASK_CRON_TOO_LONG });

/** The row's note when its file holds a cron over {@link TASK_CRON_MAX_BYTES}. */
export const TASK_CRON_TOO_LONG_IN_FILE =
  "Its schedule is too long to run. Shorten it in the skill's file.";

/** The row's note when a person's own timing is over {@link TASK_CRON_MAX_BYTES}. */
export const TASK_CRON_TOO_LONG_OWN = 'Its schedule is too long to run. Choose a shorter one.';

/**
 * {@link TaskCronSchema} for a SKILL.md `schedule:` block. A file over the cap
 * parks, and its refusal is the sentence the parked row shows as it is, so
 * the issue says so (`params.sentence`) rather than being wrapped in another.
 */
export const TaskCronFileSchema = z.string().refine(cronFitsCap, {
  message: TASK_CRON_TOO_LONG_IN_FILE,
  params: { sentence: true },
});
