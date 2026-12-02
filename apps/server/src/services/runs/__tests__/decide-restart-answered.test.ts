/**
 * The restart rule's order for a room's run (DOR-5537): a stop first, then
 * already answered, then everything else. A room turn that answered is history
 * after a restart, never carried on (the packaged Community proof, #4833).
 */
import { describe, expect, it } from 'vitest';
import { decideRestart, type RestartFacts } from '../recovery/decide-restart.js';
import type { TurnRun } from '../run-store.js';

const NOW = Date.UTC(2026, 11, 1, 12, 0, 0);

/** A room trigger's run an earlier boot owned, ended by the restart. */
function roomRun(over: Partial<TurnRun> = {}): TurnRun {
  return {
    id: 'run-1',
    chainId: 'chain-1',
    ownerEpoch: 'epoch-before',
    origin: { kind: 'room', externalAuthor: false },
    openedBy: 'person',
    runtime: 'claude-code',
    waitingOnPerson: false,
    notAfter: null,
    leaseUntil: null,
    endedAt: new Date(NOW - 1_000).toISOString(),
    startedAt: new Date(NOW - 5_000).toISOString(),
    deliveredAt: new Date(NOW - 4_000).toISOString(),
    createdAt: new Date(NOW - 6_000).toISOString(),
    endingDetail: {},
    ...over,
  } as TurnRun;
}

function facts(answered: boolean): RestartFacts {
  return {
    now: NOW,
    epoch: 'epoch-now',
    continues: () => true,
    continuationsInChain: () => 0,
    settledElsewhere: () => false,
    chainAnswered: () => answered,
  };
}

const stopped = {
  stopRequests: [{ at: new Date(NOW - 2_000).toISOString(), via: 'stop' as const }],
};

describe('decideRestart for a room’s run: stop, then answered, then the rest', () => {
  it('stopped and answered: quiet (the stop decides)', () => {
    expect(decideRestart(roomRun({ endingDetail: stopped }), facts(true))).toBe('quiet');
  });

  it('answered only: quiet, never carried on', () => {
    expect(decideRestart(roomRun(), facts(true))).toBe('quiet');
  });

  it('neither: carried on, as any cut turn', () => {
    expect(decideRestart(roomRun(), facts(false))).toBe('continued');
  });

  it('answered is a room’s fact: another run is decided as before', () => {
    const chatRun = roomRun({ origin: { kind: 'interactive' } });
    expect(decideRestart(chatRun, facts(true))).toBe('continued');
  });
});
