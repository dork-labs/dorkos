/**
 * @vitest-environment node
 *
 * Moving an agent between computers (spec `space-computer-contract` §9, W18),
 * on the real records, placements, moves and home leases with the home's clock
 * handed in: the old computer's lease ends before the agent is placed anywhere
 * else, only this move's own answer ends that wait early, and a home that
 * restarts goes on from the phase it wrote.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import type { Db } from '@dorkos/db';
import { RUNNER_LEASE_MAX_AGENTS } from '@dorkos/shared/wire/status';
import {
  HomeRunnerLeases,
  RUNNER_LEASE_VIEW_MS,
} from '../../core/hub-relay/runner-lease/home-runner-leases.js';
import { AgentMoves, type AgentMovePorts, type MoveEvent } from '../agent-moves.js';
import { LeaseGrants } from '../lease-grants.js';
import { MoveStore } from '../move-store.js';
import { PlacementSync } from '../placement-sync.js';
import { SpaceComputerStore } from '../record-store.js';

const AGENT = '01KJXYKJYW4N8QGQ5W4GB6YA01';
const PERSON = 'acct_made_up';
const BOOT = 'boot-1';

let db: Db;
let store: SpaceComputerStore;
let placements: PlacementSync;
let moves: MoveStore;
let home: string;
let a: string;
let b: string;
/** The home's steady clock. */
let now: number;
let leases: HomeRunnerLeases;
/** What was told, in order. */
let told: string[];
let rows: { agentId: string; event: MoveEvent | { kind: 'refused'; why: string } }[];
/** What the old computer answers a remove with: the boot that gave the lease up, or `null`. */
let released: () => Promise<string | null>;
/** Which computers' statuses name the lease. */
let named: Set<string>;
let off: boolean;
let running: boolean;
let worksHere: boolean;

const link = (name: string) =>
  store.createLinked({
    channelComputerId: name,
    name,
    kind: 'added',
    cloudComputerId: null,
    linkedBy: null,
    made: 'linked',
  }).id;

/** The moves over the same database, as this home, or as it is after a restart. */
function build(): AgentMoves {
  const ports: AgentMovePorts = {
    moves,
    placements,
    computers: { get: (id) => store.get(id), home: () => home },
    leases,
    enabled: () => !off,
    known: (agentId) => agentId.startsWith('01KJ'),
    running: () => running,
    worksHere: () => worksHere,
    dropCopies: async (hostId) => void told.push(`drop ${hostId === a ? 'A' : 'B'}`),
    remove: async (hostId) => {
      told.push(`remove ${hostId === a ? 'A' : 'B'}`);
      return released();
    },
    sync: (hostId) => void told.push(`sync ${hostId === a ? 'A' : 'B'}`),
    leaseNamed: (hostId) => named.has(hostId),
    wakeStarts: () => void told.push('wake'),
    transaction: (work) => db.transaction(() => work()),
    person: () => PERSON,
    failed: (error) => {
      throw error;
    },
    audit: (move, event) => void rows.push({ agentId: move.agentId, event }),
    refused: (ask, _from, why) =>
      void rows.push({ agentId: ask.agentId, event: { kind: 'refused', why } }),
  };
  return new AgentMoves(ports);
}

/** The leases this home would grant a computer in answer to a status now. */
function grants(hostId: string, bootId = BOOT): string[] {
  return new LeaseGrants({
    placements,
    leases,
    enabled: () => true,
    hostOf: () => hostId,
    leaving: (agentId, from) => {
      const open = moves.open(agentId);
      return open?.phase === 'draining' && open.fromHostId === from;
    },
    overCap: () => undefined,
  })
    .grantsFor('channel', bootId)
    .map((grant) => grant.agentId);
}

/** Let a remove and what follows it settle. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

/** The agent on A, synced there, holding its lease there. */
function onA(): void {
  placements.place(AGENT, a);
  placements.beginSync(a, AGENT, 1);
  placements.synced(a, AGENT, 1, { homePath: '/a/home', deskPath: '/a/desk' });
  expect(grants(a)).toEqual([AGENT]);
}

beforeEach(() => {
  db = createTestDb();
  store = new SpaceComputerStore(db);
  home = store.ensureOwn({ name: 'Home', installHostHash: null }).id;
  a = link('box-a');
  b = link('box-b');
  placements = new PlacementSync(db);
  moves = new MoveStore(db);
  now = 1_000;
  leases = new HomeRunnerLeases(() => now, 0);
  told = [];
  rows = [];
  released = async () => null;
  named = new Set();
  off = false;
  running = false;
  worksHere = false;
});

describe('a move from one computer to another', () => {
  it('waits out the old lease, then places, then ends when the new computer names the lease', async () => {
    onA();
    const agentMoves = build();
    expect(agentMoves.ask({ agentId: AGENT, hostId: b })).toMatchObject({ ok: true });
    await settle();
    expect(told).toEqual(['drop A', 'remove A']);
    // Neither computer is granted the agent while the old lease is out.
    now += RUNNER_LEASE_VIEW_MS - 1;
    agentMoves.tick();
    await settle();
    expect(placements.placement(AGENT)?.hostId).toBe(a);
    expect([...grants(a), ...grants(b)]).toEqual([]);

    now += 1;
    agentMoves.tick();
    expect(placements.placement(AGENT)).toMatchObject({ hostId: b, homePath: null });
    expect(agentMoves.where(AGENT).move?.phase).toBe('placed');
    expect(told.at(-1)).toBe('sync B');
    expect([grants(a), grants(b)]).toEqual([[], [AGENT]]);

    agentMoves.tick();
    expect(agentMoves.where(AGENT).move?.phase).toBe('placed');
    named.add(b);
    agentMoves.tick();
    agentMoves.tick();
    expect(agentMoves.where(AGENT)).toEqual({ hostId: b, move: undefined });
    expect(told.filter((one) => one === 'wake')).toHaveLength(1);
    expect(rows.map((row) => row.event)).toEqual([
      { kind: 'asked' },
      { kind: 'placed', releasedBy: null },
      { kind: 'done', superseded: false },
    ]);
  });

  it('counts the agent as synced nowhere from the ask on', () => {
    onA();
    build().ask({ agentId: AGENT, hostId: b });
    expect(placements.placement(AGENT)).toMatchObject({ hostId: a, homePath: null });
  });

  it('ends the wait early when the boot last granted the lease gives it up', async () => {
    onA();
    released = async () => BOOT;
    build().ask({ agentId: AGENT, hostId: b });
    await settle();
    expect(placements.placement(AGENT)?.hostId).toBe(b);
    expect(rows[1]?.event).toEqual({ kind: 'placed', releasedBy: BOOT });
  });

  it('waits the whole view when another boot says it gave the lease up', async () => {
    onA();
    released = async () => 'boot-2';
    const agentMoves = build();
    agentMoves.ask({ agentId: AGENT, hostId: b });
    await settle();
    expect(placements.placement(AGENT)?.hostId).toBe(a);
    now += RUNNER_LEASE_VIEW_MS;
    agentMoves.tick();
    expect(placements.placement(AGENT)?.hostId).toBe(b);
  });

  it('takes no late answer once the move is over', async () => {
    onA();
    let answer!: (bootId: string) => void;
    released = () => new Promise((resolve) => (answer = resolve));
    const agentMoves = build();
    agentMoves.ask({ agentId: AGENT, hostId: b });
    await settle();
    now += RUNNER_LEASE_VIEW_MS;
    agentMoves.tick();
    named.add(b);
    agentMoves.tick();
    // On its way back, it leaves B: A's old answer says nothing about that.
    expect(grants(b)).toEqual([AGENT]);
    agentMoves.ask({ agentId: AGENT, hostId: a });
    answer(BOOT);
    await settle();
    expect(placements.placement(AGENT)?.hostId).toBe(b);
  });

  it('takes no answer to an earlier move off the same computer, once the agent is back there', async () => {
    onA();
    const answers: ((bootId: string) => void)[] = [];
    released = () => new Promise((resolve) => answers.push(resolve));
    const agentMoves = build();
    const go = async (hostId: string) => {
      expect(agentMoves.ask({ agentId: AGENT, hostId })).toMatchObject({ ok: true });
      await settle();
    };
    await go(b);
    now += RUNNER_LEASE_VIEW_MS;
    agentMoves.tick();
    await go(a);
    now += RUNNER_LEASE_VIEW_MS;
    agentMoves.tick();
    expect(grants(a)).toEqual([AGENT]);
    await go(b);
    // The same boot's word, but for the first time it was asked.
    answers[0]!(BOOT);
    await settle();
    expect(placements.placement(AGENT)?.hostId).toBe(a);
    expect(leases.out(a, AGENT)).toBe(true);
  });

  it('asks the old computer once at a time, however often it looks', async () => {
    onA();
    released = () => new Promise(() => undefined);
    const agentMoves = build();
    agentMoves.ask({ agentId: AGENT, hostId: b });
    agentMoves.tick();
    agentMoves.tick();
    await settle();
    expect(told).toEqual(['drop A', 'remove A']);
  });

  it('takes each step once, and only from the step before it', () => {
    const { id } = moves.begin({ agentId: AGENT, fromHostId: a, toHostId: b, askedBy: PERSON });
    expect(moves.done(id)).toBe(false);
    expect([moves.placed(id), moves.placed(id)]).toEqual([true, false]);
    expect([moves.done(id), moves.done(id)]).toEqual([true, false]);
    expect(moves.placed(id)).toBe(false);
  });
});

describe('a home that restarts in the middle', () => {
  it('waits one full length from its boot, takes no early word, and takes each step once', async () => {
    onA();
    build().ask({ agentId: AGENT, hostId: b });
    await settle();
    now = 10;
    leases = new HomeRunnerLeases(() => now, 0);
    released = async () => BOOT;
    const restarted = build();
    restarted.resume();
    await settle();
    now = RUNNER_LEASE_VIEW_MS - 1;
    restarted.tick();
    await settle();
    expect(placements.placement(AGENT)?.hostId).toBe(a);
    now += 1;
    restarted.tick();
    restarted.tick();
    expect(placements.placement(AGENT)?.hostId).toBe(b);
    // Restarted again while the new computer has not named the lease.
    const again = build();
    again.resume();
    named.add(b);
    again.tick();
    again.tick();
    expect(rows.map((row) => row.event.kind)).toEqual(['asked', 'placed', 'done']);
  });

  it('waits a full length for a move whose placement never had a lease written', () => {
    placements.place(AGENT, a);
    leases.grant(a, AGENT, BOOT);
    build().ask({ agentId: AGENT, hostId: b });
    expect(placements.leasesBeforeRestart()).toEqual([]);
    leases = new HomeRunnerLeases(() => now, 0);
    now = RUNNER_LEASE_VIEW_MS - 1;
    const restarted = build();
    restarted.resume();
    expect(placements.placement(AGENT)?.hostId).toBe(a);
    now += 1;
    restarted.tick();
    expect(placements.placement(AGENT)?.hostId).toBe(b);
  });
});

describe('the home on one side', () => {
  it('places an idle agent of the home at once', () => {
    const agentMoves = build();
    expect(agentMoves.where(AGENT)).toEqual({ hostId: home, move: undefined });
    agentMoves.ask({ agentId: AGENT, hostId: b });
    expect(placements.placement(AGENT)?.hostId).toBe(b);
    expect(told).toEqual(['sync B']);
    expect(agentMoves.where(AGENT).move?.phase).toBe('placed');
  });

  it('ends a move home when the old computer has given the agent up', async () => {
    onA();
    const agentMoves = build();
    agentMoves.ask({ agentId: AGENT, hostId: home });
    await settle();
    expect(agentMoves.where(AGENT).hostId).toBe(a);
    now += RUNNER_LEASE_VIEW_MS;
    agentMoves.tick();
    expect(agentMoves.where(AGENT)).toEqual({ hostId: home, move: undefined });
    expect(told).toEqual(['drop A', 'remove A', 'wake']);
  });
});

describe('a refused move', () => {
  const refusedAs = (why: string, ask = { agentId: AGENT, hostId: b }) => {
    const before = moves.allOpen();
    const placed = placements.placement(AGENT);
    expect(build().ask(ask)).toEqual({ ok: false, why });
    expect(moves.allOpen()).toEqual(before);
    expect(placements.placement(AGENT)).toEqual(placed);
    expect(rows.at(-1)).toEqual({ agentId: ask.agentId, event: { kind: 'refused', why } });
  };

  it('writes no move and is recorded, with its reason', () => {
    onA();
    off = true;
    refusedAs('off');
    off = false;
    refusedAs('no_computer', { agentId: AGENT, hostId: '01JZZZZZZZZZZZZZZZZZZZZZZZ' });
    refusedAs('no_agent', { agentId: '01MADEUP', hostId: b });
    refusedAs('already_there', { agentId: AGENT, hostId: a });
    running = true;
    refusedAs('busy');
    running = false;
    store.markUnlinked(b);
    refusedAs('no_computer');
  });

  it('refuses an agent of the home with work here, and lets one on another computer go', () => {
    worksHere = true;
    refusedAs('busy');
    onA();
    expect(build().ask({ agentId: AGENT, hostId: b })).toMatchObject({ ok: true });
  });

  it('refuses a second move while the first waits', () => {
    onA();
    build().ask({ agentId: AGENT, hostId: b });
    refusedAs('moving', { agentId: AGENT, hostId: home });
  });

  it('counts the agents on their way with those already there', async () => {
    onA();
    const other = '01KJXYKJYW4N8QGQ5W4GB6YA02';
    placements.place(other, a);
    leases.grant(a, other, BOOT);
    for (let i = 1; i < RUNNER_LEASE_MAX_AGENTS; i += 1) placements.place(`filler-${i}`, b);
    expect(build().ask({ agentId: AGENT, hostId: b })).toMatchObject({ ok: true });
    expect(moves.open(AGENT)?.phase).toBe('draining');
    refusedAs('full', { agentId: other, hostId: b });
    expect(build().ask({ agentId: other, hostId: home })).toMatchObject({ ok: true });
  });
});

describe('a move whose new computer never named the lease', () => {
  it('is closed by the next one, which waits out the lease that computer may hold', async () => {
    const agentMoves = build();
    agentMoves.ask({ agentId: AGENT, hostId: a });
    expect(grants(a)).toEqual([AGENT]);
    expect(agentMoves.ask({ agentId: AGENT, hostId: b })).toMatchObject({ ok: true });
    await settle();
    expect(rows.map((row) => row.event)).toEqual([
      { kind: 'asked' },
      { kind: 'placed', releasedBy: null },
      { kind: 'done', superseded: true },
      { kind: 'asked' },
    ]);
    expect(placements.placement(AGENT)?.hostId).toBe(a);
    now += RUNNER_LEASE_VIEW_MS;
    agentMoves.tick();
    expect(placements.placement(AGENT)?.hostId).toBe(b);
  });
});
