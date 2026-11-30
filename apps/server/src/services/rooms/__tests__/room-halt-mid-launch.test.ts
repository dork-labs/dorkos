/**
 * A halt that lands while a turn is between its claim and its hand-over
 * (DOR-5555). The run's turn is being launched, so the halt does not take the
 * run back as a waiting one; the chat then turns out busy and the run goes back
 * in line. Stop must still mean stop: that room starts no later turn from what
 * was asked before it, and nothing is left waiting for "Answer here first".
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HandOverResult } from '../../session/turn-port/computer-face.js';
import type { RoomTriggerDispatcher } from '../room-trigger.js';
import { gatedRunner, settleUntil } from './room-test-harness.js';
import { boot, hops } from './room-waiting-runs.fixtures.js';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('a halt while a turn is being launched', () => {
  it('leaves no run waiting and starts no later turn when the chat was busy', async () => {
    let skew = 0;
    const runner = gatedRunner();
    const w = boot(runner, { count: 1, runNow: () => Date.now() + skew });
    const room = w.rooms[0]!;
    let answer!: (result: HandOverResult) => void;
    const handOver = vi
      .spyOn(w.h.computer!, 'handOver')
      .mockImplementationOnce(() => new Promise<HandOverResult>((resolve) => (answer = resolve)));
    w.ask(room);
    await settleUntil(() => handOver.mock.calls.length === 1, 'the hand-over under way');

    await w.h.service.haltRoom(room.id, w.h.human);
    // The chat was busy: the computer face sends the run back.
    answer({ answer: { refused: 'chat_busy' } });
    await hops();
    await w.h.record.worker.runOnce();
    await hops();

    // Past the busy chat's first retry: nothing that was asked before Stop starts a turn.
    skew += 60_000;
    await w.h.record.worker.runOnce();
    await hops();
    expect(runner.turns).toHaveLength(0);
    expect(w.runOf(room)?.status).not.toBe('queued');
    expect(w.h.service.promoteHold(room.id, w.ana, w.h.human)).toBe(false);
  });

  it('starts no turn when Stop lands while the turn is still being placed', async () => {
    const runner = gatedRunner();
    const w = boot(runner, { count: 1 });
    const room = w.rooms[0]!;
    const triggers = (w.h.service as unknown as { triggers: RoomTriggerDispatcher }).triggers;
    const place = triggers.placeTurn.bind(triggers);
    let placed!: () => void;
    const gate = new Promise<void>((resolve) => (placed = resolve));
    const placing = vi.spyOn(triggers, 'placeTurn').mockImplementationOnce(async (...args) => {
      await gate;
      return place(...args);
    });
    w.ask(room);
    await settleUntil(() => placing.mock.calls.length === 1, 'the turn being placed');

    // Claimed, not yet handed over: the runner has no turn to interrupt.
    expect(await w.h.service.haltRoom(room.id, w.h.human)).toBe(1);
    placed();
    await hops(50);
    await w.h.record.worker.runOnce();
    await hops(50);
    expect(runner.turns).toHaveLength(0);
    expect(w.runOf(room)?.status).toBe('cancelled');
    await w.h.service.triggersIdle();
  });
});
