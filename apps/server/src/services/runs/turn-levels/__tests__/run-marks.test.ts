/**
 * A mark an agent computer reports is only ever added to its run (spec
 * `space-computer-contract` §5.3, W12; G6): the outsider mark is written into
 * the column the run's freeze reads, every other key is kept, and nothing can
 * take a mark away.
 */
import { describe, expect, it } from 'vitest';
import { eq, turnRuns } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import { RunStore } from '../../run-store.js';
import { addOutsiderMark, installRunMarkRaised, runCarriesOutsiderMark } from '../run-marks.js';

const EPOCH = '01BOOTEPOCH000000000000000';

/** A fresh run in a fresh store, with its stored marks set to `marks`. */
function runWith(marks: string | null) {
  const db = createTestDb();
  const store = new RunStore(db, { epoch: EPOCH, now: () => 0 });
  const run = store.create({
    chatKey: 'chat-1',
    status: 'queued',
    openedBy: 'caller',
    origin: null,
  });
  db.update(turnRuns).set({ marks }).where(eq(turnRuns.id, run.id)).run();
  const stored = () =>
    db.select({ marks: turnRuns.marks }).from(turnRuns).where(eq(turnRuns.id, run.id)).get()?.marks;
  return { store, id: run.id, stored };
}

describe('a reported mark on a run', () => {
  it('adds the outsider mark to an unmarked run', () => {
    const { store, id, stored } = runWith(null);
    expect(runCarriesOutsiderMark(store, id)).toBe(false);
    addOutsiderMark(store, id);
    expect(JSON.parse(stored() ?? 'null')).toEqual({ outsider: true });
    expect(runCarriesOutsiderMark(store, id)).toBe(true);
  });

  it('keeps every other key, and never takes a mark away', () => {
    const { store, id, stored } = runWith(
      JSON.stringify({ outsider: true, teammate: [{ roomId: 'r', authorId: 'a' }] })
    );
    addOutsiderMark(store, id);
    addOutsiderMark(store, id);
    expect(JSON.parse(stored() ?? 'null')).toEqual({
      outsider: true,
      teammate: [{ roomId: 'r', authorId: 'a' }],
    });
  });

  it('is told to the home’s rules once its write has committed', async () => {
    const { store, id, stored } = runWith(null);
    const told: (string | null | undefined)[] = [];
    installRunMarkRaised((runId) => told.push(runId, stored()));
    store.transaction(() => {
      addOutsiderMark(store, id);
      expect(told).toEqual([]);
    });
    await Promise.resolve();
    installRunMarkRaised(null);
    expect(told).toEqual([id, '{"outsider":true}']);
  });

  it('reads an unreadable column as marked', () => {
    const { store, id } = runWith('{not json');
    expect(runCarriesOutsiderMark(store, id)).toBe(true);
  });
});
