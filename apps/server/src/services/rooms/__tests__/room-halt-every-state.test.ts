/**
 * Stop at every moment between a trigger's claim and its turn (DOR-5555): the
 * flow is parked at each state, Stop is pressed, the flow is let go, and every
 * row must hold the same four things. No turn starts after Stop (a turn already
 * running is interrupted), no run is left waiting, "Answer here first" finds
 * nothing, and the room says `halted` once.
 *
 * A room run a restart cut is never carried on here (recovery decides it
 * `quiet`), so there is no continuation state to park.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HandOverResult } from '../../session/turn-port/computer-face.js';
import type { RoomTriggerDispatcher } from '../room-trigger.js';
import {
  agentLookupFor,
  createRoomHarness,
  gatedRunner,
  settleUntil,
  type GatedRunner,
} from './room-test-harness.js';
import { boot, hops, type World } from './room-waiting-runs.fixtures.js';

afterEach(() => {
  vi.restoreAllMocks();
});

/** A gate a parked step waits on. */
function gate(): { wait: Promise<void>; open: () => void } {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => (open = resolve));
  return { wait, open };
}

interface Parked {
  /** Let the parked step go on. */
  release(): void;
  /** Whether a turn had already started when Stop was pressed. */
  running?: boolean;
}

type Park = (w: World, runner: GatedRunner) => Promise<Parked>;

const triggersOf = (w: World): RoomTriggerDispatcher =>
  (w.h.service as unknown as { triggers: RoomTriggerDispatcher }).triggers;

/** Park the computer's hand-over, answering it with `result` once let go. */
function handOverAnswering(result: HandOverResult): Park {
  return async (w) => {
    let answer!: (value: HandOverResult) => void;
    const handOver = vi
      .spyOn(w.h.computer!, 'handOver')
      .mockImplementationOnce(() => new Promise<HandOverResult>((resolve) => (answer = resolve)));
    w.ask(w.rooms[0]!);
    await settleUntil(() => handOver.mock.calls.length === 1, 'the hand-over under way');
    return { release: () => answer(result) };
  };
}

const STATES: Array<[string, Park, { debounceMs?: number }?]> = [
  [
    'waiting in its collect window, no frame',
    async (w) => {
      w.ask(w.rooms[0]!);
      await hops();
      return { release: () => undefined };
    },
    { debounceMs: 60_000 },
  ],
  [
    'claimed, its seat being placed',
    async (w) => {
      const triggers = triggersOf(w);
      const place = triggers.placeTurn.bind(triggers);
      const placed = gate();
      const placing = vi.spyOn(triggers, 'placeTurn').mockImplementationOnce(async (...args) => {
        await placed.wait;
        return place(...args);
      });
      w.ask(w.rooms[0]!);
      await settleUntil(() => placing.mock.calls.length === 1, 'the turn being placed');
      return { release: placed.open };
    },
  ],
  [
    'placed, the runner not yet handing over',
    async (w) => {
      const triggers = triggersOf(w);
      const runner = triggers.deps.runner;
      const run = runner.run.bind(runner);
      const handing = gate();
      const running = vi.spyOn(runner, 'run').mockImplementationOnce(async (request) => {
        await handing.wait;
        return run(request);
      });
      w.ask(w.rooms[0]!);
      await settleUntil(() => running.mock.calls.length === 1, 'the runner called');
      return { release: handing.open };
    },
  ],
  [
    'handed over, answered busy after Stop',
    handOverAnswering({ answer: { refused: 'chat_busy' } }),
  ],
  ['handed over, accepted after Stop', handOverAnswering({ answer: { accepted: true } })],
  [
    'accepted, its turn not started yet',
    async (w) => {
      const handOver = vi
        .spyOn(w.h.computer!, 'handOver')
        .mockResolvedValueOnce({ answer: { accepted: true } });
      w.ask(w.rooms[0]!);
      await settleUntil(() => handOver.mock.calls.length === 1, 'the hand-over accepted');
      await hops();
      return { release: () => undefined };
    },
  ],
  [
    'its turn running',
    async (w, runner) => {
      w.ask(w.rooms[0]!);
      await settleUntil(() => runner.holdsFor(w.ana) === 1, 'the turn running');
      return { release: () => undefined, running: true };
    },
  ],
];

describe('Stop at every moment between the claim and the turn', () => {
  it.each(STATES)('%s', async (_state, park, opts = {}) => {
    let skew = 0;
    const runner = gatedRunner();
    const w = boot(runner, {
      count: 1,
      runNow: () => Date.now() + skew,
      ...(opts.debounceMs !== undefined ? { debounceMs: opts.debounceMs } : {}),
    });
    const room = w.rooms[0]!;
    const parked = await park(w, runner);

    await w.h.service.haltRoom(room.id, w.h.viewer);
    parked.release();
    await hops();
    // Past every backoff and collect window: nothing asked before Stop starts a turn.
    skew += 120_000;
    for (let pass = 0; pass < 3; pass += 1) {
      await w.h.record.worker.runOnce();
      await hops();
    }

    const run = w.runOf(room);
    // A turn already running is interrupted; any other never starts (no `started` fact).
    if (parked.running) expect(runner.interrupted).toHaveLength(1);
    else expect(run?.startedAt ?? null).toBeNull();
    expect(run?.status).not.toBe('queued');
    expect(w.h.service.promoteHold(room.id, w.ana, w.h.viewer)).toBe(false);
    const halted = w.h.service
      .listEntries(room.id, w.h.viewer, { limit: 100 })
      .filter((entry) => entry.kind === 'notice' && entry.body.notice === 'halted');
    expect(halted).toHaveLength(1);
    await w.h.service.triggersIdle();
  });
});

describe('Stop reaches only what it was pressed for', () => {
  /** Park one hand-over and keep its answer for later. */
  function parkHandOver(computer: NonNullable<World['h']['computer']>) {
    const answer: { give?: (result: HandOverResult) => void } = {};
    const spy = vi
      .spyOn(computer, 'handOver')
      .mockImplementationOnce(
        () => new Promise<HandOverResult>((resolve) => (answer.give = resolve))
      );
    return { spy, answer };
  }

  it('Stop in one room leaves the same agent’s turn being launched in another', async () => {
    const w = boot(gatedRunner(), { count: 2, places: 2 });
    const [a, b] = w.rooms as [World['rooms'][0], World['rooms'][0]];
    const parked = parkHandOver(w.h.computer!);
    w.ask(b);
    await settleUntil(() => parked.spy.mock.calls.length === 1, 'B handed over');
    await w.h.service.haltRoom(a.id, w.h.viewer);
    expect(w.runOf(b)).toMatchObject({ status: 'queued' });
    expect(w.runOf(b)?.endingDetail.cancelledBecause).toBeUndefined();
    parked.answer.give!({ answer: { accepted: true } });
    await hops();
    expect(w.runOf(b)?.status).not.toBe('cancelled');
  });

  it('Stop for one member leaves another member’s turn being launched', async () => {
    const h = createRoomHarness({
      agents: agentLookupFor({
        '/agents/ana': { name: 'ana', displayName: 'Ana', responseMode: 'always' },
        '/agents/bo': { name: 'bo', displayName: 'Bo', responseMode: 'always' },
      }),
      runner: gatedRunner(),
      collect: { debounceMs: 0, maxEntries: 20 },
    });
    const room = h.service.createRoom(
      { kind: 'channel', title: 'Pair', members: [], agentPaths: ['/agents/ana', '/agents/bo'] },
      h.viewer
    );
    const ana = h.authors.resolveAgent('/agents/ana', 'ana').id;
    const bo = h.authors.resolveAgent('/agents/bo', 'bo').id;
    const parked = parkHandOver(h.computer!);
    h.service.post(room.id, h.viewer, { authorId: h.human, text: '@bo are the docs done?' });
    await settleUntil(() => parked.spy.mock.calls.length === 1, 'Bo handed over');
    await h.service.haltAgent(room.id, ana, h.viewer);
    const boRun = h.record.line.latestFor(room.id, bo);
    expect(boRun).toMatchObject({ status: 'queued' });
    expect(boRun?.endingDetail.cancelledBecause).toBeUndefined();
    parked.answer.give!({ answer: { accepted: true } });
    await hops();
  });
});
