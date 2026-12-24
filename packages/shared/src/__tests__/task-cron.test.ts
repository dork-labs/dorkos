/**
 * A task's cron is capped at 256 bytes on every write, so the frame that starts
 * its run on another computer always fits that start's budget.
 */
import { describe, it, expect } from 'vitest';
import {
  cronFitsCap,
  TaskCronSchema,
  TASK_CRON_MAX_BYTES,
  TASK_CRON_TOO_LONG,
} from '../task-cron.js';
import { CreateTaskRequestSchema, UpdateTaskRequestSchema } from '../schemas.js';

// Real crons croner reads: every minute, every hour, and a list of days.
const minutes = Array.from({ length: 60 }, (_, i) => i).join(',');
const hours = Array.from({ length: 24 }, (_, i) => i).join(',');
const AT_CAP = `${minutes} ${hours} 1,2,3,4,5,6,7,8,9,10 * *`;
const OVER_CAP = `${minutes} ${hours} 1,2,3,4,5,6,7,8,10,11 * *`;

const createBody = (cron: string) => ({
  name: 'nightly',
  description: 'sweep',
  prompt: 'go',
  target: 'global',
  cron,
});

describe('the cron length cap', () => {
  it('sits at 256 bytes, and the fixtures sit either side of it', () => {
    expect(TASK_CRON_MAX_BYTES).toBe(256);
    expect(AT_CAP).toHaveLength(256);
    expect(OVER_CAP).toHaveLength(257);
  });

  it('counts UTF-8 bytes, not characters', () => {
    // 128 two-byte characters fill the cap exactly; one more passes it while
    // still being only 129 characters long.
    expect(cronFitsCap('é'.repeat(128))).toBe(true);
    expect(cronFitsCap('é'.repeat(129))).toBe(false);
    expect(cronFitsCap('😀'.repeat(64))).toBe(true);
    expect(cronFitsCap('😀'.repeat(65))).toBe(false);
  });

  it('refuses with the plain message', () => {
    expect(TaskCronSchema.safeParse(AT_CAP).success).toBe(true);
    const result = TaskCronSchema.safeParse(OVER_CAP);
    expect(result.success).toBe(false);
    expect(result.error?.issues).toHaveLength(1);
    expect(result.error?.issues[0]?.message).toBe(TASK_CRON_TOO_LONG);
  });

  it('holds on POST /api/tasks', () => {
    expect(CreateTaskRequestSchema.safeParse(createBody(AT_CAP)).success).toBe(true);
    expect(CreateTaskRequestSchema.safeParse(createBody(OVER_CAP)).success).toBe(false);
    // An on-demand task still sends no cron at all.
    expect(CreateTaskRequestSchema.safeParse({ ...createBody(''), cron: null }).success).toBe(true);
  });

  it('holds on PATCH /api/tasks/:id, the door a package schedule’s own timing comes in by', () => {
    expect(UpdateTaskRequestSchema.safeParse({ cron: AT_CAP }).success).toBe(true);
    expect(UpdateTaskRequestSchema.safeParse({ cron: OVER_CAP }).success).toBe(false);
    expect(UpdateTaskRequestSchema.safeParse({ cron: null }).success).toBe(true);
  });
});
