/**
 * The lease rules for runs on another computer (spec `space-computer-contract`
 * §5.2 item 7, §6.5; W15; Security's lease sign-off), on a real run record and
 * a hand-moved steady clock: the home-restart rule, the lost-contact pass, and
 * the decide step for a computer's earlier boot.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { createRunRecord, type RunRecord } from '../../index.js';
import type { TurnRun } from '../../run-store.js';
import { remoteRunOwner } from '../../wire-receipts/remote-owner.js';
import { endLostContact } from '../lost-contact.js';
import { RemoteLeases } from '../remote-lease.js';
import { applyRemoteStatus, decideEarlierBoots } from '../status-handler.js';
import { RemoteChatQueue } from '../remote-chat-queue.js';
import type { RemoteStartDeps } from '../../effects/handlers/start-remote.js';

const HOST = 'dork:host:01KJXYKJYW4N8QGQ5W4GB6YH01';
const OTHER_HOST = 'dork:host:01KJXYKJYW4N8QGQ5W4GB6YH02';
const BOOT = '01KJXYKJYW4N8QGQ5W4GB6YB02';
const EARLIER = '01KJXYKJYW4N8QGQ5W4GB6YB01';
/** One remote lease: the copy's 5 minutes plus the 90-second silence timeout. */
const LEASE_MS = 390_000;

let record: RunRecord;
let close: () => void;
let clock: number;
let leases: RemoteLeases;

beforeEach(() => {
  const db = createTestDb();
  close = () => db.$client.close();
  record = createRunRecord(db, { epoch: 'home-boot', ownerHolds: () => true });
  clock = 0;
  leases = new RemoteLeases(() => clock);
});
afterEach(() => close());

/** A run in `status`, owned by `boot` of the computer; not leased in this process. */
function remoteRun(
  status: 'starting' | 'started' | 'running',
  boot = BOOT,
  openedBy: TurnRun['openedBy'] = 'caller',
  host = HOST
): TurnRun {
  const queued = record.store.create({
    chatKey: `chat-${Math.random()}`,
    status: 'queued',
    openedBy,
    origin: null,
  });
  // A wall-clock lease long past, as an old boot of the home would have saved it.
  let run = record.store.move(queued, 'starting', {
    ownerEpoch: remoteRunOwner(host, boot),
    leaseUntil: 1,
  });
  if (status !== 'starting') run = record.store.move(run, 'started', { startedAt: 'x' });
  if (status === 'running') run = record.store.move(run, 'running', { deliveredAt: 'x' });
  return run;
}

let released: string[] = [];
const pass = () =>
  endLostContact({
    runs: record.store,
    leases,
    bootAt: 0,
    release: (runId) => released.push(runId),
  });
const status = (held: string[] = [], owed: string[] = []) => ({
  bootId: BOOT,
  held: held.map((runId) => ({ runId, rulesVersion: 1 })),
  owed,
  owedMore: false,
});
/** One status, as startup applies it: reconciliation, then the decide step. */
const apply = (s: ReturnType<typeof status>) => {
  applyRemoteStatus({ runs: record.store, leases, release: () => {} }, HOST, s);
  decideEarlierBoots({ runs: record.store, leases, release: () => {} }, HOST, s);
};

describe('the home-restart lease rule', () => {
  it('counts a run it finds live one full lease from the home’s boot, never from a saved time', () => {
    const run = remoteRun('started');
    clock = LEASE_MS - 1;
    expect(pass()).toEqual([]);
    expect(record.store.get(run.id)?.status).toBe('started');
    clock = LEASE_MS;
    expect(pass()).toEqual([run.id]);
  });
});

describe('the lost-contact pass', () => {
  it('ends a starting run lost_contact through started, assumed handed over, recovery decided', () => {
    const run = remoteRun('starting');
    clock = LEASE_MS;
    pass();
    const ended = record.store.get(run.id)!;
    expect(ended).toMatchObject({ status: 'ended', ending: 'lost_contact' });
    expect(ended.startedAt).not.toBeNull();
    expect(ended.recoveryDecidedAt).not.toBeNull();
    expect(ended.endingDetail).toMatchObject({ delivery: 'unknown', assumedHandedOver: true });
  });

  it('ends a running run lost_contact with delivery unknown, and never a run in contact', () => {
    const lost = remoteRun('running');
    const kept = remoteRun('running');
    clock = 300_000;
    apply(status([kept.id]));
    clock = LEASE_MS;
    expect(pass()).toEqual([lost.id]);
    expect(record.store.get(lost.id)).toMatchObject({
      ending: 'lost_contact',
      endingDetail: expect.objectContaining({ delivery: 'unknown' }),
    });
    expect(record.store.get(kept.id)?.status).toBe('running');
  });

  it('keeps a turn the computer opened by itself while that boot names it, and ends it after', () => {
    const own = remoteRun('running', BOOT, 'runtime');
    const elsewhere = remoteRun('running', BOOT, 'runtime', OTHER_HOST);
    for (const run of [own, elsewhere]) leases.lease(run.id);
    clock = LEASE_MS - 1;
    apply(status([own.id, elsewhere.id]));
    clock = LEASE_MS + 1;
    // Only the computer that owns a run speaks for it.
    expect(pass()).toEqual([elsewhere.id]);
    clock = 2 * LEASE_MS;
    expect(pass()).toEqual([own.id]);
  });

  it('lets go of an ended run’s sent start only once its end has committed (Security, on #6211)', () => {
    released = [];
    const lost = remoteRun('running');
    clock = LEASE_MS;
    const move = vi.spyOn(record.store, 'move').mockImplementation(() => {
      throw new Error('database is locked');
    });
    // The pass goes on to the next run, and tries this one again next time.
    expect(pass()).toEqual([]);
    expect(released).toEqual([]);
    move.mockRestore();
    expect(pass()).toEqual([lost.id]);
    expect(released).toEqual([lost.id]);
  });
});

describe('the decide step for an earlier boot', () => {
  it('waits while a fact is owed, renewing the lease, then decides once nothing is', () => {
    const run = remoteRun('started', EARLIER);
    clock = 300_000;
    apply(status([], [run.id]));
    expect(record.store.get(run.id)?.status).toBe('started');
    clock = LEASE_MS + 1;
    expect(pass()).toEqual([]);
    apply(status());
    expect(record.store.get(run.id)).toMatchObject({
      status: 'ended',
      ending: 'process_died',
      endingDetail: expect.objectContaining({ delivery: 'unknown' }),
    });
    expect(record.store.get(run.id)?.recoveryDecidedAt).not.toBeNull();
  });

  it('puts a starting run back in line, and leaves a running one to recovery', () => {
    const starting = remoteRun('starting', EARLIER);
    const running = remoteRun('running', EARLIER);
    // What it decided, for the home's log (Security's S1).
    expect(
      decideEarlierBoots({ runs: record.store, leases, release: () => {} }, HOST, status())
    ).toEqual(
      expect.arrayContaining([
        { runId: starting.id, decision: 'back_in_line' },
        { runId: running.id, decision: 'ended' },
      ])
    );
    expect(record.store.get(starting.id)).toMatchObject({ status: 'queued', ownerEpoch: null });
    expect(record.store.get(running.id)).toMatchObject({ ending: 'process_died' });
    expect(record.store.get(running.id)?.recoveryDecidedAt).toBeNull();
  });

  it('never decides a run the earlier boot opened by itself', () => {
    const opened = remoteRun('started', EARLIER, 'runtime');
    const before = record.store.get(opened.id);
    apply(status());
    expect(record.store.get(opened.id)).toEqual(before);
  });
});

describe('the lease map holds only live runs (Security S2)', () => {
  it('drops a lease when an ended fact or a stop moves the run out of its turn', () => {
    const remote = {
      placementOf: () => null,
      bindingOf: () => undefined,
      boundHere: () => false,
      computerOfHost: () => null,
      agentOfChat: () => undefined,
      queue: new RemoteChatQueue(createTestDb()),
      leases,
    } as unknown as RemoteStartDeps;
    const rec = createRunRecord(createTestDb(), {
      epoch: 'home-2',
      ownerHolds: () => true,
      remote,
    });
    const make = () => {
      const queued = rec.store.create({
        chatKey: `c-${Math.random()}`,
        status: 'queued',
        openedBy: 'caller',
        origin: null,
      });
      const run = rec.store.move(queued, 'starting', { ownerEpoch: remoteRunOwner(HOST, BOOT) });
      leases.lease(run.id);
      return run;
    };
    const ended = rec.store.move(make(), 'started', { startedAt: 'x' });
    rec.store.endTurn(ended, 'completed');
    expect(leases.holds(ended.id)).toBe(false);
    const stopped = make();
    rec.starts.cancel(stopped.id, 'stopped');
    expect(leases.holds(stopped.id)).toBe(false);
  });

  it('forgets, at each lost-contact pass, a lease whose run is no longer live', () => {
    leases.lease('01KJXYKJYW4N8QGQ5W4GB6YR77');
    expect(leases.holds('01KJXYKJYW4N8QGQ5W4GB6YR77')).toBe(true);
    pass();
    expect(leases.holds('01KJXYKJYW4N8QGQ5W4GB6YR77')).toBe(false);
  });
});

describe('a status names only its own computer’s runs (Security S3)', () => {
  it('leaves another computer’s leases untouched, even with its runs named and owed cut', () => {
    const theirs = remoteRun('running', BOOT, 'caller', OTHER_HOST);
    const theirsEarlier = remoteRun('started', EARLIER, 'caller', OTHER_HOST);
    leases.lease(theirs.id);
    leases.lease(theirsEarlier.id);
    clock = 300_000;
    const named = { ...status([theirs.id], [theirsEarlier.id]), owedMore: true };
    apply(named);
    // Neither dropped by the status nor renewed by it: each holds to its own end, no further.
    clock = LEASE_MS - 1;
    expect(leases.holds(theirs.id)).toBe(true);
    expect(leases.holds(theirsEarlier.id)).toBe(true);
    clock = LEASE_MS;
    expect(leases.holds(theirs.id)).toBe(false);
    expect(leases.holds(theirsEarlier.id)).toBe(false);
    expect(record.store.get(theirsEarlier.id)?.status).toBe('started');
  });
});
