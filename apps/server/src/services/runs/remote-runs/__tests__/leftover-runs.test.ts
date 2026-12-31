/**
 * A restarted computer's earlier runs, and the leases of remote runs, on a
 * real run record and a hand-moved steady clock (spec `space-computer-contract`
 * §5.2, §5.9, §6.5; step W17): O12 end to end, the way out of a cut owed list
 * (O21), a person's stop that never waits on owed facts (R4), lost contact
 * after a stricter push that never arrived (D17), and a wall clock that jumps
 * on the home (D18).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ulid } from 'ulidx';
import { createTestDb } from '@dorkos/test-utils/db';
import { COMPUTER_STATUS_MAX_OWED } from '@dorkos/shared/wire/status';
import { createRunRecord, type RunRecord } from '../../index.js';
import type { TurnRun } from '../../run-store.js';
import { remoteRunOwner } from '../../wire-receipts/remote-owner.js';
import { endLostContact } from '../lost-contact.js';
import { RemoteLeases } from '../remote-lease.js';
import { remoteFactsOver } from './remote-fact-fakes.js';
import { decideEarlierBoots } from '../status-handler.js';

const HOST = 'dork:host:01KJXYKJYW4N8QGQ5W4GB6YH01';
const BOOT = '01KJXYKJYW4N8QGQ5W4GB6YB02';
const EARLIER = '01KJXYKJYW4N8QGQ5W4GB6YB01';
/** One remote lease: the copy's 5 minutes plus the 90-second silence timeout. */
const LEASE_MS = 390_000;

let record: RunRecord;
let close: () => void;
let clock: number;
let leases: RemoteLeases;
let awaiting: Set<string>;
let told: string[];

beforeEach(() => {
  const db = createTestDb();
  close = () => db.$client.close();
  record = createRunRecord(db, { epoch: 'home-boot', ownerHolds: () => true });
  clock = 0;
  leases = new RemoteLeases(() => clock);
  awaiting = new Set();
  told = [];
});
afterEach(() => {
  vi.useRealTimers();
  close();
});

/** A run in `status`, owned by `boot` of the computer. */
function remoteRun(status: 'starting' | 'started' | 'running', boot = EARLIER): TurnRun {
  const queued = record.store.create({
    chatKey: `chat-${Math.random()}`,
    status: 'queued',
    openedBy: 'caller',
    origin: null,
  });
  let run = record.store.move(queued, 'starting', { ownerEpoch: remoteRunOwner(HOST, boot) });
  if (status !== 'starting') run = record.store.move(run, 'started', { startedAt: 'x' });
  if (status === 'running') run = record.store.move(run, 'running', { deliveredAt: 'x' });
  return run;
}

const deps = () => ({
  runs: record.store,
  leases,
  release: () => {},
  awaiting,
  onAwaiting: (runId: string) => told.push(runId),
});
const statusOf = (owed: string[] = [], owedMore = false) => ({ bootId: BOOT, owed, owedMore });

describe('O12: a computer restart with runs live', () => {
  it('awaits while owed, takes the late ended fact, then decides the rest, each stamped', () => {
    const withFact = remoteRun('running');
    const running = remoteRun('running');
    const starting = remoteRun('starting');
    // Nothing is owed for the starting one: no started fact means its words were never handed over.
    expect(decideEarlierBoots(deps(), HOST, statusOf([withFact.id, running.id]))).toEqual([
      { runId: starting.id, decision: 'back_in_line' },
    ]);
    expect(record.store.get(withFact.id)!.status).toBe('running');
    // A later status still owes for both: nothing written, and nobody told again.
    expect(decideEarlierBoots(deps(), HOST, statusOf([withFact.id, running.id]))).toEqual([]);
    expect(told.sort()).toEqual([withFact.id, running.id].sort());
    // The earlier boot's ended fact arrives from its outbox.
    remoteFactsOver(record.store).apply(
      { kind: 'ended', runId: withFact.id, ending: 'completed' },
      { hostId: HOST, bootId: EARLIER }
    );
    expect(record.store.get(withFact.id)).toMatchObject({ status: 'ended', ending: 'completed' });
    const decided = decideEarlierBoots(deps(), HOST, statusOf());
    expect(decided).toEqual([{ runId: running.id, decision: 'ended' }]);
    expect(record.store.get(running.id)).toMatchObject({ ending: 'process_died' });
    // Told it awaits once, however many statuses list it.
    expect(told.filter((id) => id === running.id)).toHaveLength(1);
  });
});

describe('O21: the way out of a cut owed list', () => {
  it('decides nothing while the list is cut, and decides once it is whole again', () => {
    const run = remoteRun('started');
    const others = Array.from({ length: COMPUTER_STATUS_MAX_OWED }, () => ulid());
    decideEarlierBoots(deps(), HOST, statusOf(others, true));
    expect(record.store.get(run.id)!.status).toBe('started');
    // The home acknowledged the outbox; the mark cleared.
    decideEarlierBoots(deps(), HOST, statusOf());
    expect(record.store.get(run.id)).toMatchObject({ status: 'ended', ending: 'process_died' });
  });
});

describe('R4: a person’s stop never waits on owed facts', () => {
  it('decides the other runs when one run’s chat cannot be marked, and that one later', () => {
    const [stuck, other] = [remoteRun('running'), remoteRun('running')];
    for (const run of [stuck, other]) {
      record.store.annotate(run.id, {
        endingDetail: { stopRequests: [{ via: 'stop', at: 'x', outcome: 'unconfirmed' }] as never },
      });
    }
    let busy = true;
    const markChat = (sessionId: string) => {
      if (busy && sessionId === stuck.sessionId) throw new Error('database is locked');
    };
    const decide = () => decideEarlierBoots({ ...deps(), markChat }, HOST, statusOf());
    expect(decide()).toEqual([{ runId: other.id, decision: 'stopped' }]);
    expect(record.store.get(stuck.id)!.status).toBe('running');
    busy = false;
    expect(decide()).toEqual([{ runId: stuck.id, decision: 'stopped' }]);
  });

  it('ends a running run stopped, and cancels a starting one, while facts are still owed', () => {
    const running = remoteRun('running');
    const starting = remoteRun('starting');
    for (const run of [running, starting]) {
      record.store.annotate(run.id, {
        endingDetail: { stopRequests: [{ via: 'stop', at: 'x', outcome: 'unconfirmed' }] as never },
      });
    }
    const decided = decideEarlierBoots(deps(), HOST, statusOf([running.id, starting.id]));
    expect(decided).toEqual(
      expect.arrayContaining([
        { runId: running.id, decision: 'stopped' },
        { runId: starting.id, decision: 'stopped' },
      ])
    );
    expect(record.store.get(running.id)).toMatchObject({ status: 'ended', ending: 'stopped' });
    expect(record.store.get(running.id)!.recoveryDecidedAt).not.toBeNull();
    expect(record.store.get(starting.id)).toMatchObject({ status: 'cancelled' });
  });
});

describe('the lease of a remote run', () => {
  const pass = () => endLostContact({ runs: record.store, leases, bootAt: 0, release: () => {} });

  it('D17: with a stricter push never acknowledged and no status, ends lost_contact by 6.5 minutes', () => {
    const run = remoteRun('running', BOOT);
    leases.lease(run.id);
    clock = 300_001;
    // The computer's copy ran out at 5 minutes; the home's view lasts the silence timeout more.
    expect(pass()).toEqual([]);
    clock = LEASE_MS + 1;
    expect(pass()).toEqual([run.id]);
    expect(record.store.get(run.id)).toMatchObject({ ending: 'lost_contact' });
  });

  it('D18: a wall clock that jumps an hour either way moves no lease', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const run = remoteRun('running', BOOT);
    leases.lease(run.id);
    vi.setSystemTime(Date.now() + 60 * 60 * 1_000);
    clock = 60_000;
    expect(pass()).toEqual([]);
    vi.setSystemTime(Date.now() - 2 * 60 * 60 * 1_000);
    clock = LEASE_MS - 1;
    expect(pass()).toEqual([]);
    clock = LEASE_MS + 1;
    expect(pass()).toEqual([run.id]);
  });
});
