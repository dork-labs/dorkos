/**
 * A SKILL.md saved before the cron length cap parks on its next sync with the
 * sentence its row shows (`scheduleTooLongNote` in the client), not a log line.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { parseSkillFile } from '@dorkos/skills/parser';
import { SkillFrontmatterSchema } from '@dorkos/skills/schema';
import { TASK_CRON_TOO_LONG_IN_FILE } from '@dorkos/shared/task-cron';
import { TaskStore } from '../task-store.js';
import { readScheduleFromSkill } from '../skills-root-discovery.js';

const FILE = '/tmp/tasks/nightly/SKILL.md';
const minutes = Array.from({ length: 60 }, (_, i) => i).join(',');
const hours = Array.from({ length: 24 }, (_, i) => i).join(',');
const OVER_CAP = `${minutes} ${hours} 1,2,3,4,5,6,7,8,10,11 * *`;
const content = (cron: string) =>
  `---\nname: nightly\ndescription: Sweeps nightly\nschedule:\n  cron: '${cron}'\n---\nSweep.\n`;

function discover(text: string) {
  const parsed = parseSkillFile(FILE, text, SkillFrontmatterSchema);
  if (!parsed.ok) throw new Error(parsed.error);
  const found = readScheduleFromSkill(parsed.definition, { resolvedPath: FILE, scope: 'global' });
  if (!found) throw new Error('No schedule');
  return found;
}

let store: TaskStore;
beforeEach(() => {
  store = new TaskStore(createTestDb());
});
afterEach(() => store.close());

describe('a SKILL.md with a cron over the cap', () => {
  it('parks its running row with the plain sentence, written by DorkOS', () => {
    const live = store.fileSync.upsertFromFile(discover(content('0 3 * * *')).def);
    expect(live.status).toBe('active');

    const found = discover(content(OVER_CAP));
    expect(found.problem).toBe(TASK_CRON_TOO_LONG_IN_FILE);
    const parked = store.fileSync.upsertFromFile(found.def, undefined, {
      source: 'discovery',
      problem: found.problem,
    });

    expect(parked).toMatchObject({
      id: live.id,
      status: 'pending_approval',
      reason: TASK_CRON_TOO_LONG_IN_FILE,
      reasonSource: 'dorkos',
    });
  });
});
