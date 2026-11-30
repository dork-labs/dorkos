/**
 * Rows the architect's review found could not fail (T10b): the read cursor
 * moves only at `started`, never at the claim; a re-seat moves a waiting run to
 * the new chat before its turn; an archive takes a waiting run back at once,
 * not only when it is let go.
 *
 * Driven like `room-waiting-runs.test.ts`: the real room service, run record,
 * admission and slots, with the turn scripted.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HandOverResult } from '@dorkos/shared/turn-hand-over';
import { gatedRunner, settleUntil } from './room-test-harness.js';
import { boot, hops } from './room-waiting-runs.fixtures.js';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('a waiting run, where a row could not fail before', () => {
  it('the read cursor stays put while the hand-over is under way, and moves once the run starts', async () => {
    const runner = gatedRunner();
    const w = boot(runner, { count: 1 });
    const room = w.rooms[0]!;
    const computer = w.h.computer!;
    const real = computer.handOver.bind(computer);
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    const handOver = vi
      .spyOn(computer, 'handOver')
      .mockImplementationOnce(async (request): Promise<HandOverResult> => {
        await gate;
        return real(request);
      });
    const cursorOf = () => w.h.store.getMember(room.id, w.ana)?.lastReadSeq ?? 0;
    const before = cursorOf();
    const asked = w.ask(room);
    await settleUntil(() => handOver.mock.calls.length === 1, 'the hand-over under way');
    await hops();
    // Claimed and built, not started: the message is still unread.
    expect(cursorOf()).toBe(before);

    open();
    await settleUntil(() => runner.holdsFor(w.ana) === 1, 'Ana’s turn running');
    await settleUntil(() => cursorOf() === asked.seq, 'the cursor at the message');
    runner.releaseAll();
    await w.h.service.triggersIdle();
  });

  it('a seat moved while the run waits: its turn runs in the new chat', async () => {
    const runner = gatedRunner();
    const w = boot(runner);
    const [a, b] = w.rooms;
    w.ask(a!);
    await settleUntil(() => runner.holdsFor(w.ana) === 1, 'Ana mid-turn in room A');
    w.ask(b!);
    await settleUntil(() => w.runOf(b!)?.waitReason === 'agent_busy', 'room B waiting');
    const saved = w.runOf(b!)!.sessionId;
    // The seat moves to another chat while the run waits (a re-seat).
    const moved = crypto.randomUUID();
    expect(w.h.store.rebindRoomSession(b!.id, w.ana, moved)).toBe(true);
    expect(moved).not.toBe(saved);

    runner.release(w.ana);
    await settleUntil(() => runner.turns.length === 2, 'room B’s turn');
    expect(runner.turns[1]!.sessionId).toBe(moved);
    runner.releaseAll();
    await w.h.service.triggersIdle();
  });

  it('an archive takes a waiting run back at once, before anything lets it go', async () => {
    const runner = gatedRunner();
    const w = boot(runner);
    const [a, b] = w.rooms;
    w.ask(a!);
    await settleUntil(() => runner.holdsFor(w.ana) === 1, 'Ana mid-turn in room A');
    w.ask(b!);
    await settleUntil(() => w.runOf(b!)?.waitReason === 'agent_busy', 'room B waiting');

    w.h.service.updateRoom(b!.id, w.h.human, { archived: true });
    expect(w.runOf(b!)).toMatchObject({
      status: 'cancelled',
      endingDetail: { cancelledBecause: 'left' },
    });
    runner.releaseAll();
    await w.h.service.triggersIdle();
    expect(runner.turns).toHaveLength(1);
  });
});
