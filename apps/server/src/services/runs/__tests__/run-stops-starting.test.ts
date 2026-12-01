/**
 * A stop request on a run still starting (DOR-5566): a Stop is kept, so the run
 * is never built again if it comes back in line; a pause's mark is not, since a
 * pause lifts and the run then runs, and is carried on after a restart, as
 * before.
 */
import { describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { decideRestart } from '../recovery/decide-restart.js';
import { RunStore } from '../run-store.js';
import { writeStopRequest } from '../run-stops.js';

/** A run of one chat, moved to `starting` by this process. */
function startingRun() {
  const store = new RunStore(createTestDb(), {
    epoch: '01KSTOPSTARTING0000000000A',
    ownerHolds: () => true,
  });
  const run = store.create({
    chatKey: 'chat-a',
    status: 'queued',
    openedBy: 'caller',
    origin: null,
  });
  store.move(run, 'starting', store.lease());
  return { store, runId: run.id };
}

describe('a stop asked of a run still starting', () => {
  it('keeps a Stop on the run', () => {
    const { store, runId } = startingRun();
    expect(writeStopRequest(store, 'chat-a', { via: 'stop' })?.runId).toBe(runId);
    expect(store.get(runId)?.endingDetail.stopRequests?.[0]?.via).toBe('stop');
  });

  it('keeps no pause mark, so the turn that then runs is carried on after a restart as before', () => {
    const { store, runId } = startingRun();
    expect(writeStopRequest(store, 'chat-a', { via: 'pause' })).toBeUndefined();
    const cut = {
      ...store.get(runId)!,
      ending: 'process_died' as const,
      ownerEpoch: '01KADEADBOOT00000000000000',
    };
    expect(
      decideRestart(cut, {
        now: Date.now(),
        epoch: '01KTHISBOOT000000000000000',
        continues: () => true,
        continuationsInChain: () => 0,
        settledElsewhere: () => false,
      })
    ).toBe('continued');
  });
});
