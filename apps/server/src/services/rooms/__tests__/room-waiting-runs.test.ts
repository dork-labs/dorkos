/**
 * A held room trigger is a waiting run (T10b, spec turns-survive-restarts
 * §3.10), driven through the real room service, the real run record, admission
 * and the room's slots; only the turn is scripted (`room-test-harness.ts`).
 *
 * The proof rows of §3.10 that are T10b-1's: a trigger held across a restart and
 * let go when the run in its way is retired (K12 without the continuation), a
 * run saved inside the collector's wait that survives a restart and goes no
 * earlier, two entries in one run, a repeated start that picks the same
 * trigger, the read cursor at `started`, first in first out and a moved one
 * first, a freed slot that starts the next without a backoff, a room waiting on
 * its own turn that holds back nobody, a build that throws freeing its slot, and
 * a pause that ends a waiting run with its line.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '@dorkos/db';
import type { RoomWithRoster } from '@dorkos/shared/room-schemas';
import { EFFECT_RETRY_BACKOFF_MS } from '../../runs/effects/worker.js';
import { RUN_LEASE_MS } from '../../runs/index.js';
import {
  agentLookupFor,
  createRoomHarness,
  gatedRunner,
  scriptedRunner,
  settleUntil,
  type RoomHarness,
  type ScriptedTurnRunner,
} from './room-test-harness.js';

const ANA_PATH = '/agents/ana';
const agents = agentLookupFor({
  [ANA_PATH]: { name: 'ana', displayName: 'Ana', responseMode: 'always' },
});

afterEach(() => {
  vi.restoreAllMocks();
});

interface World {
  h: RoomHarness;
  ana: string;
  rooms: RoomWithRoster[];
  ask(room: RoomWithRoster, text?: string): ReturnType<RoomHarness['service']['post']>;
  runOf(room: RoomWithRoster): ReturnType<RoomHarness['record']['line']['latestFor']>;
}

/** A boot of the rooms subsystem on `db` (fresh when absent), with `count` channels of Ana's. */
function boot(
  runner: ScriptedTurnRunner,
  opts: {
    db?: Db;
    count?: number;
    rooms?: RoomWithRoster[];
    places?: number;
    debounceMs?: number;
    runNow?: () => number;
    pausedAgent?: () => { name: string } | undefined;
  } = {}
): World {
  const h = createRoomHarness({
    agents,
    runner,
    ...(opts.db ? { db: opts.db } : {}),
    maxConcurrentTurnsPerAgent: opts.places ?? 1,
    collect: { debounceMs: opts.debounceMs ?? 0, maxEntries: 20 },
    ...(opts.runNow ? { runNow: opts.runNow } : {}),
    ...(opts.pausedAgent ? { pausedAgent: opts.pausedAgent } : {}),
  });
  const ana = h.authors.resolveAgent(ANA_PATH, 'ana').id;
  const rooms =
    opts.rooms ??
    Array.from({ length: opts.count ?? 2 }, (_, index) =>
      h.service.createRoom(
        { kind: 'channel', title: `Room ${index + 1}`, members: [], agentPaths: [ANA_PATH] },
        h.human
      )
    );
  return {
    h,
    ana,
    rooms,
    ask: (room, text = '@ana what is left here?') =>
      h.service.post(room.id, { authorId: h.human, text }),
    runOf: (room) => h.record.line.latestFor(room.id, ana),
  };
}

/** Let the worker and the room settle without advancing any timer. */
async function hops(n = 50): Promise<void> {
  for (let i = 0; i < n; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('a held trigger is a waiting run', () => {
  it('two entries before its turn make one waiting run, answered in one turn', async () => {
    const runner = scriptedRunner(() => 'both answered');
    const w = boot(runner, { count: 1, debounceMs: 60_000 });
    const room = w.rooms[0]!;
    w.ask(room, '@ana is the build green?');
    w.ask(room, '@ana and the styles?');
    const runs = w.h.record.store.waitingPlaced();
    expect(runs).toHaveLength(1);
    expect(w.h.record.line.holdOf(runs[0]!.id)!.triggers).toHaveLength(2);
    expect(runner.turns).toHaveLength(0);
  });

  it('K12: a trigger held behind another room’s run across a restart goes when that run is retired', async () => {
    let skew = 0;
    const clock = (): number => Date.now() + skew;
    const first = gatedRunner();
    const before = boot(first, { runNow: clock });
    const [a, b] = before.rooms;
    before.ask(a!);
    await settleUntil(() => first.holdsFor(before.ana) === 1, 'Ana mid-turn in room A');
    before.ask(b!);
    await hops();
    expect(before.runOf(b!)).toMatchObject({ status: 'queued', waitReason: 'agent_busy' });

    // The process dies: its worker stops, and room A's turn never ends.
    before.h.record.worker.stop();
    const second = gatedRunner();
    const after = boot(second, { db: before.h.db, rooms: [a!, b!], runNow: clock });
    // Past room B's backoff but inside A's lease: B is asked about again, and
    // the dead boot's run still holds the agent's one place (rebuilt at boot).
    skew += 2_000;
    await after.h.record.worker.runOnce();
    await hops();
    expect(second.turns).toHaveLength(0);
    expect(after.runOf(b!)).toMatchObject({ status: 'queued', waitReason: 'agent_busy' });
    expect(
      (after.h.record.effects.openStartOf(after.runOf(b!)!.id)?.outcome as { busyRetries?: number })
        ?.busyRetries
    ).toBeGreaterThanOrEqual(2);

    skew += RUN_LEASE_MS + 1_000;
    await after.h.record.worker.runOnce();
    await settleUntil(() => second.holdsFor(after.ana) === 1, 'room B let go once A was retired');
    expect(second.turns[0]!.roomId).toBe(b!.id);
    second.releaseAll();
    await after.h.service.triggersIdle();
  });

  it('a run saved inside the collector’s wait survives a restart and is not let go early', async () => {
    let skew = 0;
    const clock = (): number => Date.now() + skew;
    const runner = scriptedRunner(() => 'on it');
    const before = boot(runner, { count: 1, debounceMs: 60_000, runNow: clock });
    const room = before.rooms[0]!;
    before.ask(room);
    before.h.record.worker.stop();

    const again = scriptedRunner(() => 'on it');
    const after = boot(again, {
      db: before.h.db,
      rooms: [room],
      debounceMs: 60_000,
      runNow: clock,
    });
    await after.h.record.worker.runOnce();
    await hops();
    expect(again.turns, 'not before its collector wait has passed').toHaveLength(0);
    expect(after.runOf(room)).toMatchObject({ status: 'queued' });

    skew += 61_000;
    await after.h.record.worker.runOnce();
    await settleUntil(() => again.turns.length === 1, 'the saved trigger to run after the restart');
    expect(again.turns[0]!.prompt).toBe('@ana what is left here?');
  });

  it('a repeated start picks the same trigger, the cursor moves only at started, and a later entry opens a new run', async () => {
    const runner = gatedRunner();
    const w = boot(runner, { count: 1 });
    const room = w.rooms[0]!;
    w.h.computer!.refuseAsBusy(1);
    const asked = w.ask(room, '@ana first question');
    await settleUntil(() => w.runOf(room)?.waitReason === 'chat_busy', 'the run back in line');
    const run = w.runOf(room)!;
    const picked = w.h.record.line.holdOf(run.id)!.pick;
    expect(picked).toBe(asked.id);
    // A start that never ran moves nothing.
    expect(w.h.store.getMember(room.id, w.ana)!.lastReadSeq).toBeLessThan(asked.seq);

    // An entry after the pick does not join it: it opens a new waiting run.
    const later = w.ask(room, '@ana a later question');
    expect(w.h.record.line.latestFor(room.id, w.ana)!.id).not.toBe(run.id);
    expect(w.h.record.line.holdOf(run.id)!.triggers.map((t) => t.entryId)).toEqual([asked.id]);

    // The retry picks the same trigger, and the cursor stops at it.
    await new Promise((resolve) => setTimeout(resolve, EFFECT_RETRY_BACKOFF_MS[0] + 300));
    await settleUntil(() => runner.holdsFor(w.ana) === 1, 'the repeated start to run');
    expect(runner.turns[0]!.prompt).toBe('@ana first question');
    expect(w.h.store.getMember(room.id, w.ana)!.lastReadSeq).toBe(asked.seq);
    expect(w.h.store.getMember(room.id, w.ana)!.lastReadSeq).toBeLessThan(later.seq);
    runner.releaseAll();
    await settleUntil(() => runner.turns.length === 2, 'the later question to run next');
    runner.releaseAll();
    await w.h.service.triggersIdle();
  });

  it('the agent’s waiting rooms go in place order, and a moved one goes first', async () => {
    const runner = gatedRunner();
    const w = boot(runner, { count: 3 });
    const [a, b, c] = w.rooms;
    w.ask(a!);
    await settleUntil(() => runner.holdsFor(w.ana) === 1, 'Ana mid-turn in room A');
    w.ask(b!);
    w.ask(c!);
    await hops();
    expect(w.h.record.line.answerHereFirst(w.runOf(c!)!.id)).toBe(true);

    runner.release(w.ana);
    await settleUntil(() => runner.turns.length === 2, 'the next room to start');
    expect(runner.turns[1]!.roomId).toBe(c!.id);
    runner.release(w.ana);
    await settleUntil(() => runner.turns.length === 3, 'the last room to start');
    expect(runner.turns[2]!.roomId).toBe(b!.id);
    runner.releaseAll();
    await w.h.service.triggersIdle();
  });

  it('a freed slot starts the next room at once, without a backoff', async () => {
    const runner = gatedRunner();
    const w = boot(runner);
    const [a, b] = w.rooms;
    w.ask(a!);
    await settleUntil(() => runner.holdsFor(w.ana) === 1, 'Ana mid-turn in room A');
    w.ask(b!);
    await settleUntil(() => w.runOf(b!)?.waitReason === 'agent_busy', 'room B waiting on a place');
    // Let it wait twice, so its next try is the worker's second backoff away (5 s):
    // only the freed slot can start it sooner.
    const retries = (): number =>
      (w.h.record.effects.openStartOf(w.runOf(b!)!.id)?.outcome as { busyRetries?: number } | null)
        ?.busyRetries ?? 0;
    for (let i = 0; i < 40 && retries() < 2; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(retries()).toBeGreaterThanOrEqual(2);
    const freedAt = Date.now();
    runner.release(w.ana);
    await settleUntil(() => runner.holdsFor(w.ana) === 1, 'room B to start');
    expect(Date.now() - freedAt).toBeLessThan(EFFECT_RETRY_BACKOFF_MS[0]);
    expect(runner.turns[1]!.roomId).toBe(b!.id);
    runner.releaseAll();
    await w.h.service.triggersIdle();
  });

  it('a room waiting on its own turn does not hold back another room with a free place', async () => {
    const runner = gatedRunner();
    const w = boot(runner, { places: 2 });
    const [a, b] = w.rooms;
    w.ask(a!);
    await settleUntil(() => runner.holdsFor(w.ana) === 1, 'Ana mid-turn in room A');
    w.ask(a!, '@ana one more thing here');
    await settleUntil(
      () => w.runOf(a!)?.waitReason === 'chat_busy',
      'room A’s own follow-up waiting'
    );
    w.ask(b!);
    await settleUntil(() => runner.holdsFor(w.ana) === 2, 'room B to take the free place');
    expect(runner.turns.map((turn) => turn.roomId)).toEqual([a!.id, b!.id]);
    runner.releaseAll();
    await settleUntil(() => runner.turns.length === 3, 'room A’s follow-up to run');
    runner.releaseAll();
    await w.h.service.triggersIdle();
  });

  it('a build that throws frees its slot', async () => {
    const runner = gatedRunner();
    const w = boot(runner);
    const [a, b] = w.rooms;
    const getRoom = w.h.store.getRoom.bind(w.h.store);
    let threw = false;
    vi.spyOn(w.h.store, 'getRoom').mockImplementation((roomId) => {
      if (
        !threw &&
        roomId === a!.id &&
        w.h.record.line.latestFor(a!.id, w.ana)?.status === 'queued'
      ) {
        threw = true;
        throw new Error('the room store is gone for a moment');
      }
      return getRoom(roomId);
    });
    w.ask(a!);
    await settleUntil(() => threw, 'room A’s build to throw');
    await hops();
    expect(w.runOf(a!)).toMatchObject({ status: 'queued' });
    // Its slot was let go, so another room's message takes the agent's one place.
    w.ask(b!);
    await settleUntil(() => runner.holdsFor(w.ana) === 1, 'room B to start in the freed place');
    expect(runner.turns[0]!.roomId).toBe(b!.id);
    runner.releaseAll();
    // A throw is retried with the worker's backoff.
    await new Promise((resolve) => setTimeout(resolve, EFFECT_RETRY_BACKOFF_MS[0] + 300));
    await settleUntil(() => runner.turns.length === 2, 'room A’s build, tried again');
    runner.releaseAll();
    await w.h.service.triggersIdle();
  });

  it('a pause that lands while a run waits on a slot ends it with the paused line, never a silent wait', async () => {
    let paused = false;
    const runner = gatedRunner();
    const w = boot(runner, { pausedAgent: () => (paused ? { name: 'Ana' } : undefined) });
    const [a, b] = w.rooms;
    w.ask(a!);
    await settleUntil(() => runner.holdsFor(w.ana) === 1, 'Ana mid-turn in room A');
    w.ask(b!);
    await settleUntil(() => w.runOf(b!)?.waitReason === 'agent_busy', 'room B waiting on a place');
    paused = true;
    runner.release(w.ana);
    await settleUntil(() => w.runOf(b!)?.status === 'cancelled', 'room B’s run cancelled');
    expect(w.runOf(b!)!.endingDetail.cancelledBecause).toBe('paused');
    expect(w.runOf(b!)!.waitReason).toBeNull();
    await settleUntil(
      () =>
        w.h.service
          .listEntries(b!.id, w.h.human, { limit: 50 })
          .some((entry) => entry.body.notice === 'agent_paused'),
      'the paused line in room B'
    );
    await w.h.service.triggersIdle();
  });
});
