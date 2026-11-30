/**
 * A room trigger chain's owed line (`post_room_outcome`, T10b-2): what cut a
 * chain is read from its record, and the frame's settle ends the effect and
 * forgets the chain's answers in one write, or does nothing before it is owed.
 */
import { describe, expect, it, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { createRunRecord } from '../index.js';
import { RoomOutcomes } from '../effects/handlers/room-outcome.js';

const EPOCH = '01BXXR00MRUN0000000000000D';

function world() {
  const record = createRunRecord(createTestDb(), { epoch: EPOCH });
  const outcomes = new RoomOutcomes({
    runs: record.store,
    effects: record.effects,
    now: () => Date.now(),
  });
  const at = Date.now();
  const entryId = 'room-a-e1';
  const run = record.line.save({
    sessionId: crypto.randomUUID(),
    hold: {
      roomId: 'room-a',
      authorId: 'ana',
      agentPath: '/agents/ana',
      displayName: 'Ana',
      firstEntryId: entryId,
      firstAt: at,
      triggers: [{ entryId, reason: 'mention', depth: 0, engaged: null, duringTurn: false, at }],
      parked: false,
    },
    availableAt: at,
  });
  const owed = () => record.effects.byKey(`room-outcome:${run.chainId}`);
  return { record, outcomes, run, owed };
}

describe('a cut chain recovery did not carry on', () => {
  it('says DorkOS restarted only when another boot owned the run', () => {
    const gone = world();
    gone.outcomes.decided({ ...gone.run, ownerEpoch: 'an-earlier-boot' }, 'not_resumable', EPOCH);
    expect(gone.owed()?.payload).toMatchObject({ cut: 'restart' });

    const own = world();
    own.outcomes.decided({ ...own.run, ownerEpoch: EPOCH }, 'quiet', EPOCH);
    expect(own.owed()?.payload).toMatchObject({ cut: 'stopped' });

    const carried = world();
    carried.outcomes.decided(carried.run, 'continued', EPOCH);
    expect(carried.owed()).toBeUndefined();
  });
});

describe('the frame settling a chain’s line', () => {
  it('ends the effect and forgets the answers together, and nothing before the line is owed', () => {
    const { outcomes, run, owed } = world();
    const forget = vi.fn();
    outcomes.settle(run.chainId, forget);
    expect(forget).not.toHaveBeenCalled();

    outcomes.owe(run);
    outcomes.settle(run.chainId, forget);
    expect(forget).toHaveBeenCalledTimes(1);
    expect(owed()?.state).toBe('done');
  });
});
