/**
 * A room turn a restart cut, carried on (T10b-2, spec turns-survive-restarts
 * §3.10, §7.3): the continuation takes the dead run's place and is built by the
 * room, and its chain gets one line. The test runtime declares
 * `continuesInterruptedTurn`; no real runtime does today.
 *
 * A "kill" is a boot that stops its worker and is dropped with its frame open;
 * the next boot runs on the same database once every lease has run out.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { eq, turnRuns } from '@dorkos/db';
import type { RoomWithRoster } from '@dorkos/shared/room-schemas';
import { RUN_LEASE_MS } from '../../runs/index.js';
import { gatedRunner, outcomeRunner, settleUntil, viewerOf } from './room-test-harness.js';
import type { ScriptedTurnRunner } from './room-test-harness.js';
import { boot, hops, type World } from './room-waiting-runs.fixtures.js';
import { setRoomSeatPlaces, type SeatPlace } from '../reseat/seat-places.js';

afterEach(() => {
  setRoomSeatPlaces(null);
  vi.restoreAllMocks();
});

/** The room's lines about Ana. */
function lines(w: World, room: RoomWithRoster): Array<string | undefined> {
  return w.h.service
    .listEntries(room.id, w.h.viewer, { limit: 100 })
    .filter((entry) => entry.kind === 'notice' && entry.body.subjectAuthorId === w.ana)
    .map((entry) => entry.body.notice);
}

/** Let the next boot's worker run a few passes. */
async function passes(w: World, n = 3): Promise<void> {
  for (let i = 0; i < n; i += 1) {
    await w.h.record.worker.runOnce();
    await hops();
  }
}

/**
 * Ana is mid-turn in room A on a person's question, her trigger in room B
 * waits for her one place, and the boot dies. The next boot carries A on.
 */
async function cutInA(opts: {
  next: ScriptedTurnRunner;
  posted?: boolean;
  /** Before the next boot's worker runs. */
  beforeWork?: (after: World) => void;
  perRoomBudget?: number;
  /** A stranger asks in A, not the owner. */
  stranger?: boolean;
  /** Before the boot dies, with A's running run. */
  beforeKill?: (before: World, run: ReturnType<World['runOf']> & object) => void;
}) {
  let skew = 0;
  const clock = (): number => Date.now() + skew;
  const runner = gatedRunner();
  const before = boot(runner, { count: 2, runNow: clock, continuesCut: true });
  const [a, b] = before.rooms as [RoomWithRoster, RoomWithRoster];
  if (opts.stranger) {
    const miguel = before.h.authors.resolveExternal({
      platformType: 'telegram',
      instanceId: 'tg-main',
      platformUserId: '145223',
      displayName: 'Miguel',
    });
    before.h.store.addMember({
      roomId: a.id,
      authorId: miguel.id,
      responseMode: 'always',
      joinedAt: new Date().toISOString(),
    });
    before.h.service.post(a.id, viewerOf(before.h.service, miguel.id), {
      authorId: miguel.id,
      text: '@ana is the build green?',
    });
  } else {
    before.ask(a, '@ana is the build green?');
  }
  await settleUntil(() => runner.holdsFor(before.ana) === 1, 'Ana mid-turn in A');
  if (opts.posted) {
    before.h.service.postFromTool(a.id, viewerOf(before.h.service, before.ana), {
      authorId: before.ana,
      text: 'Green.',
    });
  }
  before.ask(b, '@ana and the docs?');
  await hops();
  const first = before.runOf(a)!;
  opts.beforeKill?.(before, first);
  before.h.record.worker.stop();
  const after = boot(opts.next, {
    db: before.h.db,
    rooms: [a, b],
    runNow: clock,
    continuesCut: true,
    ...(opts.perRoomBudget !== undefined ? { perRoomBudget: opts.perRoomBudget } : {}),
  });
  skew += RUN_LEASE_MS + 1_000;
  opts.beforeWork?.(after);
  await passes(after);
  /** Move the clock on: past a retry's backoff, or past every lease for the next boot. */
  const advance = (ms: number): void => {
    skew += ms;
  };
  return { a, b, after, first, clock, advance };
}

describe('K12, the continuation leg', () => {
  it('the continuation takes A’s place and runs before B, with the continuation words and A’s pick', async () => {
    const next = gatedRunner();
    const { a, b, after, first } = await cutInA({ next });
    const chain = after.h.record.store.runsInChain(first.chainId);
    expect(chain.map((run) => run.endingDetail.restart ?? run.status)).toEqual([
      'continued',
      'running',
    ]);
    // The room built it: its words, the first attempt's pick, and the place it kept.
    const continuation = chain[1]!;
    const request = after.h.computer!.requests.at(-1)!;
    expect(request.runId).toBe(continuation.id);
    expect(request.content).toBe(
      'DorkOS restarted while you were working, so that turn was stopped. Check what you ' +
        'were doing and carry on. Background work that stopped: none.'
    );
    expect(after.h.record.line.holdOf(continuation.id)?.pick).toBe(
      after.h.record.line.holdOf(first.id)?.pick
    );
    expect(after.runOf(b)).toMatchObject({ status: 'queued', waitReason: 'agent_busy' });
    // It ends: B goes next.
    next.release(after.ana);
    await passes(after);
    expect(after.runOf(b)?.status).not.toBe('queued');
    expect(after.h.computer!.requests.at(-1)!.room?.roomId).toBe(b.id);
  });

  it('a boot between the continuation’s making and its start still keeps its place first', async () => {
    const next = gatedRunner();
    const { b, after, first, clock, advance } = await cutInA({
      next,
      // Its hand-over is refused once: it is made, back in line, and not started.
      beforeWork: (w) => w.h.computer!.refuseAsBusy(1),
    });
    expect(after.h.record.store.runsInChain(first.chainId)[1]?.status).toBe('queued');
    after.h.record.worker.stop();
    const third = boot(gatedRunner(), {
      db: after.h.db,
      rooms: after.rooms,
      runNow: clock,
      continuesCut: true,
    });
    advance(RUN_LEASE_MS + 1_000);
    await passes(third);
    const chain = third.h.record.store.runsInChain(first.chainId);
    expect(chain[1]?.status).toBe('running');
    expect(third.runOf(b)).toMatchObject({ status: 'queued', waitReason: 'agent_busy' });
  });
});

describe('a continuation whose agent moved to another computer', () => {
  it.each([
    { what: 'stays behind', place: (): SeatPlace => 'left' },
    {
      what: 'can’t be read',
      place: (): SeatPlace => {
        throw new Error('The placement could not be read.');
      },
    },
  ])('ends with its chain’s one line when its chat $what', async ({ place }) => {
    const prepareMove = vi.fn();
    const next = outcomeRunner(() => ({ text: null }));
    const { a, after, first } = await cutInA({
      next,
      beforeWork: (w) => {
        const cut = w.h.store.getRoomSession(w.rooms[0]!.id, w.ana);
        setRoomSeatPlaces({
          placeOf: ({ sessionId }) => (sessionId === cut ? place() : 'takes_turns'),
          prepareMove,
        });
      },
    });
    await passes(after);
    const chain = after.h.record.store.runsInChain(first.chainId);
    expect(chain).toHaveLength(2);
    expect(chain[1]).toMatchObject({ status: 'cancelled', sessionId: first.sessionId });
    expect(prepareMove).not.toHaveBeenCalled();
    expect(next.turns.filter((turn) => turn.roomId === a.id)).toEqual([]);
    expect(lines(after, a)).toHaveLength(1);
    expect(lines(after, a)).not.toContain('agent_unavailable');
  });
});

describe('a chain’s one line', () => {
  it('a chain its first attempt already answered is history: never carried on, and no line', async () => {
    // The packaged Community proof (#4833 reverted): the agent posted its reply,
    // the restart caught its run before the run's end was saved, and the next
    // boot carried the answered entry on into a second turn.
    const next = outcomeRunner(() => ({ text: null }));
    const { a, after, first } = await cutInA({ next, posted: true });
    await passes(after);
    const chain = after.h.record.store.runsInChain(first.chainId);
    expect(chain.map((run) => run.endingDetail.restart)).toEqual(['quiet']);
    expect(next.turns.filter((turn) => turn.roomId === a.id)).toEqual([]);
    expect(lines(after, a)).toEqual([]);
  });

  it('a continuation that never starts ends its chain: one restart line', async () => {
    const { a, after, first } = await cutInA({
      next: gatedRunner(),
      beforeWork: (w) => w.h.computer!.refuseAsBusy(1),
    });
    const continuation = after.h.record.store.runsInChain(first.chainId)[1]!;
    after.h.record.starts.cancel(continuation.id, 'start_failed');
    await passes(after);
    expect(lines(after, a)).toEqual(['turn_failed']);
  });

  it('a continuation is the same turn for the room’s budget: it takes no second count', async () => {
    const next = outcomeRunner(() => ({ text: null }));
    const { a, after } = await cutInA({ next, perRoomBudget: 2 });
    // The first attempt took one of two; the continuation takes none, so the next question runs.
    after.ask(a, '@ana and the tests?');
    await passes(after, 6);
    const inA = next.turns.filter((turn) => turn.roomId === a.id).map((turn) => turn.prompt);
    expect(inA).toEqual([
      expect.stringContaining('DorkOS restarted while you were working'),
      '@ana and the tests?',
    ]);
  });
});

describe('two runs on one room and member’s source (Q4)', () => {
  it('an entry while the continuation waits opens a new run behind it', async () => {
    const next = gatedRunner();
    const { a, after, first, advance } = await cutInA({
      next,
      beforeWork: (w) => w.h.computer!.refuseAsBusy(1),
    });
    const continuation = after.h.record.store.runsInChain(first.chainId)[1]!;
    after.ask(a, '@ana one more thing');
    await hops();
    const fresh = after.runOf(a)!;
    expect(fresh.id).not.toBe(continuation.id);
    expect(after.h.record.line.openFor(a.id, after.ana)?.run.id).toBe(fresh.id);
    expect(after.h.record.store.findBySource(fresh.sourceRef!)?.id).toBe(fresh.id);
    advance(5_000);
    await passes(after);
    expect(after.h.record.store.get(continuation.id)?.status).toBe('running');
    expect(after.h.record.store.get(fresh.id)).toMatchObject({ status: 'queued' });
  });
});

describe('the hand-over’s origin (§5)', () => {
  it('a stranger’s turn says so on its run, and its continuation carries it', async () => {
    const { after, first } = await cutInA({ next: gatedRunner(), stranger: true });
    const [dead, continuation] = after.h.record.store.runsInChain(first.chainId);
    expect(dead?.origin).toEqual({ kind: 'room', externalAuthor: true });
    expect(continuation?.origin).toEqual({ kind: 'room', externalAuthor: true });
    // Its stored starting mark follows the corrected origin (one-wake-and-watchers §6.4).
    const marks = after.h.db
      .select({ marks: turnRuns.marks })
      .from(turnRuns)
      .where(eq(turnRuns.id, dead!.id))
      .get()?.marks;
    expect(JSON.parse(marks ?? 'null')).toEqual({ outsider: true });
    expect(after.h.computer!.requests.at(-1)?.origin).toEqual({
      kind: 'room',
      externalAuthor: true,
    });
  });
});

describe('what a restart never carries on', () => {
  it('a run past its own deadline gets its line and no turn', async () => {
    const next = gatedRunner();
    const { a, after, first } = await cutInA({
      next,
      beforeKill: (before, run) =>
        before.h.record.store.annotate(run.id, { notAfter: Date.now() + 500 }),
    });
    expect(after.h.record.store.runsInChain(first.chainId)).toHaveLength(1);
    expect(next.turns.filter((turn) => turn.roomId === a.id)).toEqual([]);
    expect(lines(after, a)).toEqual(['turn_failed']);
  });

  it('a run Stop reached after it answered: never carried on, and no line', async () => {
    const next = gatedRunner();
    const { a, after, first } = await cutInA({
      next,
      posted: true,
      beforeKill: (before, run) =>
        before.h.record.store.annotate(run.id, {
          endingDetail: { stopRequests: [{ at: new Date().toISOString(), via: 'stop' }] },
        }),
    });
    const chain = after.h.record.store.runsInChain(first.chainId);
    expect(chain.map((run) => run.endingDetail.restart)).toEqual(['quiet']);
    expect(next.turns.filter((turn) => turn.roomId === a.id)).toEqual([]);
    expect(lines(after, a)).toEqual([]);
  });

  it('a run Stop reached, its stop unconfirmed, is never carried on or built again', async () => {
    const next = gatedRunner();
    const { a, after, first } = await cutInA({
      next,
      beforeKill: (before, run) =>
        before.h.record.store.annotate(run.id, {
          endingDetail: { stopRequests: [{ at: new Date().toISOString(), via: 'stop' }] },
        }),
    });
    const chain = after.h.record.store.runsInChain(first.chainId);
    expect(chain.map((run) => run.endingDetail.restart)).toEqual(['quiet']);
    expect(next.turns.filter((turn) => turn.roomId === a.id)).toEqual([]);
    expect(lines(after, a)).toEqual([]);
  });
});
