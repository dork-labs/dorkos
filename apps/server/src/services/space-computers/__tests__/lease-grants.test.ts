/**
 * @vitest-environment node
 *
 * Which runner leases a status is granted (spec `space-computer-contract` §9,
 * step W18; Security's C2, C5, C9): one for each agent placed on that linked
 * computer and not leaving it, at most 256, written down before it leaves.
 */
import { describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { eq, spaceComputerAgents, type Db } from '@dorkos/db';
import { HomeRunnerLeases } from '../../core/hub-relay/runner-lease/home-runner-leases.js';
import { LeaseGrants, type LeaseGrantPorts } from '../lease-grants.js';
import { PlacementSync } from '../placement-sync.js';
import { SpaceComputerStore } from '../record-store.js';

const BOOT = '01KJXYKJYW4N8QGQ5W4GB6YB01';
const NEXT_BOOT = '01KJXYKJYW4N8QGQ5W4GB6YB02';
const CHANNEL = 'cmp-otter';
const WALL = Date.parse('2026-12-24T12:00:00.000Z');

/** The nth agent's id. */
const agent = (n: number) => `01KJXYKJYW4N8QGQ5W4GB6${String(n).padStart(4, '0')}`;

const linked = (store: SpaceComputerStore, channelComputerId: string) =>
  store.createLinked({
    channelComputerId,
    name: channelComputerId,
    kind: 'added',
    cloudComputerId: null,
    linkedBy: null,
    made: 'linked',
  }).id;

function grantsOver(over: Partial<LeaseGrantPorts> = {}) {
  const db = createTestDb();
  const store = new SpaceComputerStore(db);
  const hostId = linked(store, CHANNEL);
  const placements = new PlacementSync(db);
  const t = { now: 1_000 };
  const leases = new HomeRunnerLeases(() => t.now);
  const grants = new LeaseGrants({
    placements,
    leases,
    enabled: () => true,
    hostOf: (computerId) => (computerId === CHANNEL ? hostId : null),
    leaving: () => false,
    overCap: (id, count) => store.noRunnerLease(id, count),
    wall: () => WALL,
    ...over,
  });
  return { db, store, hostId, placements, t, leases, grants };
}

const row = (db: Db, agentId: string) =>
  db.select().from(spaceComputerAgents).where(eq(spaceComputerAgents.agentId, agentId)).get();

describe('LeaseGrants', () => {
  it('grants each agent placed on the computer, and writes which boot has it', () => {
    const { db, store, hostId, placements, leases, grants } = grantsOver();
    placements.place(agent(1), hostId);
    placements.place(agent(2), linked(store, 'cmp-heron'));
    expect(grants.grantsFor(CHANNEL, BOOT)).toEqual([{ agentId: agent(1), lifeMs: 300_000 }]);
    expect(row(db, agent(1))).toMatchObject({
      leaseUntil: '2026-12-24T12:05:00.000Z',
      leaseBootId: BOOT,
    });
    expect(row(db, agent(2))).toMatchObject({ leaseUntil: null, leaseBootId: null });
    expect(leases.grantedTo(hostId, agent(1), BOOT)).toBe(true);
    expect(placements.leasesBeforeRestart()).toEqual([{ agentId: agent(1), hostId, bootId: BOOT }]);
  });

  it('grants nothing with the setting off, to no linked record, or to an agent leaving', () => {
    for (const over of [
      { enabled: () => false },
      { hostOf: () => null },
      { leaving: () => true },
    ] satisfies Partial<LeaseGrantPorts>[]) {
      const { db, hostId, placements, leases, grants } = grantsOver(over);
      placements.place(agent(1), hostId);
      expect(grants.grantsFor(CHANNEL, BOOT)).toEqual([]);
      expect(row(db, agent(1))?.leaseUntil).toBeNull();
      expect(leases.out(hostId, agent(1))).toBe(false);
    }
  });

  it('keeps a new boot waiting until the old boot’s lease has ended here (C2)', () => {
    const { db, hostId, placements, t, grants } = grantsOver();
    placements.place(agent(1), hostId);
    grants.grantsFor(CHANNEL, BOOT);
    t.now += 389_999;
    expect(grants.grantsFor(CHANNEL, NEXT_BOOT)).toEqual([]);
    expect(row(db, agent(1))?.leaseBootId).toBe(BOOT);
    t.now += 1;
    expect(grants.grantsFor(CHANNEL, NEXT_BOOT)).toHaveLength(1);
    expect(row(db, agent(1))?.leaseBootId).toBe(NEXT_BOOT);
  });

  it('grants nothing it could not write down first', () => {
    const { hostId, placements, leases, grants } = grantsOver({
      placements: {
        placedOn: () => [
          { agentId: agent(1), hostId, factsVersion: 0, homePath: null, deskPath: null },
        ],
        leaseGranted: () => {
          throw new Error('disk full');
        },
      },
    });
    placements.place(agent(1), hostId);
    expect(() => grants.grantsFor(CHANNEL, BOOT)).toThrow('disk full');
    expect(leases.out(hostId, agent(1))).toBe(false);
  });

  it('never grants more than 256: the longest placed keep theirs, the rest are a fault (C9)', () => {
    const { store, hostId, placements, leases, grants } = grantsOver();
    for (let n = 0; n < 258; n++) {
      placements.place(agent(n), hostId, new Date(WALL + n).toISOString());
    }
    const granted = grants.grantsFor(CHANNEL, BOOT);
    expect(granted).toHaveLength(256);
    expect(granted.at(-1)?.agentId).toBe(agent(255));
    expect(leases.out(hostId, agent(256))).toBe(false);
    expect(store.get(hostId)?.events[0]).toMatchObject({ code: 'no-runner-lease', count: 2 });
  });

  it('keeps the work a computer stopped at a lease’s end as one counted event for each reason', () => {
    const { store, hostId } = grantsOver();
    const since = '2026-12-20T10:00:00.000Z';
    store.leaseEnded(hostId, { why: 'lapsed', chats: 2, since });
    store.leaseEnded(hostId, { why: 'slept', chats: 1, since });
    store.leaseEnded(hostId, { why: 'clock-unreadable', chats: 4, since });
    store.leaseEnded(hostId, { why: 'lapsed', chats: 1, since: '2026-12-20T11:00:00.000Z' });
    expect(store.get(hostId)?.events.filter((one) => one.code.startsWith('lease-'))).toEqual(
      expect.arrayContaining([
        { code: 'lease-lapsed', at: since, count: 3 },
        { code: 'lease-slept', at: since, count: 1 },
        { code: 'lease-clock-unreadable', at: since, count: 4 },
      ])
    );
  });

  it('forgets the lease mark when the agent is placed elsewhere', () => {
    const { db, store, hostId, placements, grants } = grantsOver();
    placements.place(agent(1), hostId);
    grants.grantsFor(CHANNEL, BOOT);
    placements.place(agent(1), linked(store, 'cmp-heron'));
    expect(row(db, agent(1))).toMatchObject({ leaseUntil: null, leaseBootId: null });
  });
});
