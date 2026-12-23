/**
 * The run's rules version on its row (spec `space-computer-contract` §6.5,
 * W10): 0 before the first copy, one higher with each signed copy, kept
 * across a reopen of the store.
 */
import { describe, expect, it } from 'vitest';
import { eq, turnRuns } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import { RunStore } from '../../run-store.js';
import { createRunRulesVersion } from '../run-rules-version.js';

const EPOCH = '01BOOTEPOCH000000000000000';

describe('the run’s rules version', () => {
  it('starts at 0, rises by one per signed copy, and is the row’s', () => {
    const db = createTestDb();
    const store = new RunStore(db, { epoch: EPOCH, now: () => 0 });
    const run = store.create({
      chatKey: 'chat-heron',
      status: 'queued',
      openedBy: 'caller',
      origin: null,
    });
    const other = store.create({
      chatKey: 'chat-wren',
      status: 'queued',
      openedBy: 'caller',
      origin: null,
    });
    const row = (id: string) =>
      db.select({ v: turnRuns.rulesVersion }).from(turnRuns).where(eq(turnRuns.id, id)).get()?.v;
    expect(row(run.id)).toBe(0);
    const versions = createRunRulesVersion(db);
    expect([versions.next(run.id), versions.next(run.id), versions.next(other.id)]).toEqual([
      1, 2, 1,
    ]);
    // A new source over the same store, as after a restart, carries on from the row.
    expect(createRunRulesVersion(db).next(run.id)).toBe(3);
    expect(row(run.id)).toBe(3);
    expect(versions.next('01KJXYKJYW4N8QGQ5W4GB6YR99')).toBeNull();
  });
});
