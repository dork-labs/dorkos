/**
 * The edges of a held trigger as a waiting run (T10b), from review round 1 and
 * the architect's ruling on the trim: a start that fails for good, a follow-up
 * behind the member's own long turn, a repeat the computer face already holds,
 * a member's claim still held when its next run is let go, and the cap.
 *
 * Driven like `room-waiting-runs.test.ts`: the real room service, run record,
 * admission and slots, with the turn scripted.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EFFECT_MAX_ATTEMPTS, EFFECT_RETRY_BACKOFF_MS } from '../../runs/effects/worker.js';
import { agentKey, type ActiveClaim } from '../room-claims.js';
import type { RoomTriggerDispatcher } from '../room-trigger.js';
import { heardRun } from '../room-trigger/waiting-runs.js';
import { gatedRunner, scriptedRunner, settleUntil } from './room-test-harness.js';
import { boot, hops, type World } from './room-waiting-runs.fixtures.js';

afterEach(() => {
  vi.restoreAllMocks();
});

/** The room's trigger dispatcher, for the slots and the claim map. */
function triggersOf(w: World): RoomTriggerDispatcher {
  return (w.h.service as unknown as { triggers: RoomTriggerDispatcher }).triggers;
}

/** Wait in real time, up to `ms`, for `reached`. */
async function reachedWithin(reached: () => boolean, ms: number): Promise<void> {
  const until = Date.now() + ms;
  while (!reached()) {
    if (Date.now() > until) throw new Error(`not reached within ${ms} ms`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** The room's notice kinds about Ana. */
function noticesAboutAna(w: World, roomId: string): string[] {
  return w.h.service
    .listEntries(roomId, w.h.viewer, { limit: 100 })
    .filter((entry) => entry.kind === 'notice' && entry.body.subjectAuthorId === w.ana)
    .map((entry) => entry.body.notice ?? 'unknown');
}

/** The entries Ana's 👀 still stands on in a room. */
function standingFor(triggers: RoomTriggerDispatcher, roomId: string, authorId: string): string[] {
  const standing = (
    triggers.receipts as unknown as {
      standing: Map<string, { entries: Map<string, number> }>;
    }
  ).standing.get(agentKey(roomId, authorId));
  return [...(standing?.entries.keys() ?? [])];
}

describe('a waiting run at its edges', () => {
  it('a start that fails for good ends with turn_failed, and the room settles', async () => {
    let skew = 0;
    const w = boot(
      scriptedRunner(() => 'on it'),
      { count: 1, runNow: () => Date.now() + skew }
    );
    vi.spyOn(w.h.computer!, 'handOver').mockRejectedValue(new Error('the computer is away'));
    const room = w.rooms[0]!;
    w.ask(room);
    for (let attempt = 0; attempt <= EFFECT_MAX_ATTEMPTS; attempt += 1) {
      await hops(20);
      skew += 11 * 60_000;
      await w.h.record.worker.runOnce();
    }
    await settleUntil(() => w.runOf(room)?.status === 'cancelled', 'the run given up on');
    expect(w.runOf(room)!.endingDetail.cancelledBecause).toBe('start_failed');
    await settleUntil(() => noticesAboutAna(w, room.id).length > 0, 'the failed line');
    await w.h.service.triggersIdle();
    // The frame's close and the run watch can both hear it: one line, whichever is second.
    heardRun(triggersOf(w), w.runOf(room)!);
    await hops(20);
    expect(noticesAboutAna(w, room.id)).toEqual(['turn_failed']);
  });

  it('a follow-up behind the member’s own long turn outlives the late-reply ceiling and is answered', async () => {
    const runner = gatedRunner();
    const w = boot(runner, { count: 1, holdCeilingMs: 50 });
    const room = w.rooms[0]!;
    w.ask(room, '@ana run the long job');
    await settleUntil(() => runner.holdsFor(w.ana) === 1, 'Ana mid-turn');
    w.ask(room, '@ana and one more thing');
    await settleUntil(() => w.runOf(room)?.waitReason === 'chat_busy', 'the follow-up waiting');
    // Well past the ceiling, and a worker pass: it waits on as long as her turn runs.
    await new Promise((resolve) => setTimeout(resolve, 150));
    await w.h.record.worker.runOnce();
    expect(w.runOf(room)).toMatchObject({ status: 'queued', notAfter: null });
    expect(noticesAboutAna(w, room.id)).toEqual([]);

    runner.release(w.ana);
    await settleUntil(() => runner.turns.length === 2, 'the follow-up to run');
    expect(runner.turns[1]!.prompt).toBe('@ana and one more thing');
    runner.releaseAll();
    await w.h.service.triggersIdle();
    expect(noticesAboutAna(w, room.id)).toEqual([]);
  });

  it('a hand-over the computer face already holds keeps the run’s slot', async () => {
    const runner = gatedRunner();
    const w = boot(runner);
    const [a, b] = w.rooms;
    // The computer face is running room A's run from an earlier hand-over.
    const running = new Set<string>();
    const handOver = vi.spyOn(w.h.computer!, 'handOver').mockImplementationOnce(async (request) => {
      running.add(request.runId);
      return { answer: { refused: 'already_held' } };
    });
    vi.spyOn(w.h.computer!, 'holds').mockImplementation((runId) => running.has(runId));
    w.ask(a!);
    await settleUntil(
      () => handOver.mock.calls.length === 1,
      'the hand-over answered already_held'
    );
    await hops();
    expect(triggersOf(w).slots.holds(w.runOf(a!)!.id)).toBe(true);
    // So Ana's one place is still taken: room B waits rather than starting a second turn.
    w.ask(b!);
    await settleUntil(() => w.runOf(b!)?.waitReason === 'agent_busy', 'room B waiting on a place');
    expect(runner.turns).toHaveLength(0);
  });

  it('waits for the member’s last frame to drop its claim before its next turn starts', async () => {
    const runner = scriptedRunner(() => 'on it');
    const w = boot(runner, { count: 1 });
    const room = w.rooms[0]!;
    const key = agentKey(room.id, w.ana);
    const triggers = triggersOf(w);
    // The last turn's run ended (its slot is free) but its frame still holds the claim.
    const lingering: ActiveClaim = {
      roomId: room.id,
      cascadeRoot: 'old-root',
      authorId: w.ana,
      agentPath: '/agents/ana',
      entryId: 'old-entry',
      dispatchId: 'old-dispatch',
      depth: 1,
      aside: false,
      spokeViaTool: false,
      reactedViaTool: false,
      claimedAt: new Date().toISOString(),
      pastDeadline: false,
      activityPublishedAt: 0,
    };
    triggers.claimed.set(key, lingering);
    w.ask(room);
    await settleUntil(() => w.runOf(room)?.waitReason === 'chat_busy', 'the next run back in line');
    expect(runner.turns).toHaveLength(0);
    expect(triggers.claimed.get(key)).toBe(lingering);

    // Released as `busy` (its own turn was sent back), which wakes no other run;
    // the bounce does. Waited on well past the first retry, so a backoff would show.
    const released = Date.now();
    triggers.releaseOwnClaim(key, 'old-dispatch', 'busy');
    await reachedWithin(() => runner.turns.length === 1, 3 * EFFECT_RETRY_BACKOFF_MS[0]);
    expect(Date.now() - released).toBeLessThan(EFFECT_RETRY_BACKOFF_MS[0]);
    await w.h.service.triggersIdle();
  });
  it('an answered run’s ending leaves the 👀 on a message a newer waiting run still owes', async () => {
    const runner = gatedRunner();
    const w = boot(runner, { count: 1 });
    const room = w.rooms[0]!;
    const triggers = triggersOf(w);
    w.ask(room, '@ana first');
    await settleUntil(() => runner.holdsFor(w.ana) === 1, 'Ana answering the first');
    const answered = w.runOf(room)!;
    const second = w.ask(room, '@ana second');
    await settleUntil(() => w.runOf(room)?.id !== answered.id, 'a second run opened');
    expect(standingFor(triggers, room.id, w.ana)).toContain(second.id);
    runner.release(w.ana);
    await settleUntil(
      () => w.h.record.line.get(answered.id)?.status === 'settled',
      'the first run settled'
    );
    await settleUntil(() => runner.holdsFor(w.ana) === 1, 'Ana answering the second');
    await hops();
    expect(standingFor(triggers, room.id, w.ana)).toContain(second.id);
    runner.releaseAll();
    await w.h.service.triggersIdle();
  });
});

describe('the cap (rooms.collectMaxEntries)', () => {
  it('a full collection with a free slot goes without waiting the window, and the next message opens a second run', async () => {
    const runner = gatedRunner();
    const w = boot(runner, { count: 1, debounceMs: 60_000, maxEntries: 2 });
    const room = w.rooms[0]!;
    w.ask(room, '@ana one');
    w.ask(room, '@ana two');
    // A minute-long window: only the cap can have let it go.
    await settleUntil(() => runner.holdsFor(w.ana) === 1, 'the full collection let go');
    const first = w.runOf(room)!;
    expect(runner.turns[0]!.prompt).toBe('@ana two');

    w.ask(room, '@ana three');
    const second = w.runOf(room)!;
    expect(second.id).not.toBe(first.id);
    expect(w.h.record.line.holdOf(second.id)!.triggers).toHaveLength(1);
    // The second waits its own minute-long window; Stop takes it back so the room settles.
    await w.h.service.haltRoom(room.id, w.h.viewer);
    runner.releaseAll();
    await w.h.service.triggersIdle();
  });

  it('a burst past the cap while the slot is taken keeps the newest, and the others reach the turn unread', async () => {
    const runner = gatedRunner();
    const w = boot(runner, { maxEntries: 2 });
    const [a, b] = w.rooms;
    w.ask(a!);
    await settleUntil(() => runner.holdsFor(w.ana) === 1, 'Ana mid-turn in room A');
    const burst = ['one', 'two', 'three', 'four'].map((text) => w.ask(b!, `@ana ${text}`));
    await hops();
    const waiting = w.runOf(b!)!;
    expect(w.h.record.line.holdOf(waiting.id)!.triggers.map((t) => t.entryId)).toEqual([
      burst[2]!.id,
      burst[3]!.id,
    ]);

    runner.release(w.ana);
    await settleUntil(() => runner.turns.length === 2, 'room B’s turn');
    const turn = runner.turns[1]!;
    expect(turn.prompt).toBe('@ana four');
    expect(turn.roomContext.gathered?.map((entry) => entry.id)).toEqual([burst[2]!.id]);
    // None lost: the two that dropped off the list are still unread, as background.
    const unread = turn.roomContext.pending.map((entry) => entry.id);
    expect(unread).toEqual(expect.arrayContaining([burst[0]!.id, burst[1]!.id]));
    runner.releaseAll();
    await w.h.service.triggersIdle();
  });
});
