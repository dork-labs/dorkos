/**
 * A SKILL.md `schedule:` block holds its cron to 256 bytes, like every request
 * that writes one. A file saved before the cap is not dropped: it still parses as
 * a skill, and its schedule becomes a complaint that discovery parks a row with.
 */
import { describe, it, expect } from 'vitest';
import { TASK_CRON_TOO_LONG_IN_FILE } from '@dorkos/shared/task-cron';
import {
  ScheduleBlockSchema,
  hasSchedule,
  isInvalidSchedule,
  scheduleProblem,
} from '../schedule-schema.js';
import { SkillFrontmatterSchema } from '../schema.js';

const minutes = Array.from({ length: 60 }, (_, i) => i).join(',');
const hours = Array.from({ length: 24 }, (_, i) => i).join(',');
const AT_CAP = `${minutes} ${hours} 1,2,3,4,5,6,7,8,9,10 * *`;
const OVER_CAP = `${minutes} ${hours} 1,2,3,4,5,6,7,8,10,11 * *`;

describe('the schedule block cron cap', () => {
  it('accepts a cron of exactly 256 bytes and refuses 257', () => {
    expect([AT_CAP.length, OVER_CAP.length]).toEqual([256, 257]);
    expect(ScheduleBlockSchema.safeParse({ cron: AT_CAP }).success).toBe(true);
    expect(ScheduleBlockSchema.safeParse({ cron: OVER_CAP }).success).toBe(false);
  });

  it('keeps a file saved with a longer cron, and says plainly what is wrong', () => {
    const meta = SkillFrontmatterSchema.parse({
      name: 'nightly',
      description: 'Sweeps nightly',
      schedule: { cron: OVER_CAP },
    });

    // Still a skill; its schedule is a complaint, not silently on-demand.
    expect(hasSchedule(meta)).toBe(false);
    expect(isInvalidSchedule(meta.schedule)).toBe(true);
    // The sentence the parked row shows, as it is, not wrapped in the generic one.
    expect(scheduleProblem(meta)).toBe(TASK_CRON_TOO_LONG_IN_FILE);
  });
});
