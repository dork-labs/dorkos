/**
 * A halt that lands while a turn is between its claim and its hand-over
 * (DOR-5555). The run's turn is being launched, so the halt does not take the
 * run back as a waiting one; the chat then turns out busy and the run goes back
 * in line. Stop must still mean stop: that room starts no later turn from what
 * was asked before it, and nothing is left waiting for "Answer here first".
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HandOverResult } from '../../session/turn-port/computer-face.js';
import { holdRun, releaseRun } from '../../session/turn-port/facts.js';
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

    await w.h.service.haltRoom(room.id, w.h.viewer);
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
    expect(w.h.service.promoteHold(room.id, w.ana, w.h.viewer)).toBe(false);
  });

  it('takes the run back when Stop lands before an accepted hand-over has started its turn', async () => {
    const runner = gatedRunner();
    const w = boot(runner, { count: 1 });
    const room = w.rooms[0]!;
    let answer!: (result: HandOverResult) => void;
    const handOver = vi
      .spyOn(w.h.computer!, 'handOver')
      .mockImplementationOnce(() => new Promise<HandOverResult>((resolve) => (answer = resolve)));
    w.ask(room);
    await settleUntil(() => handOver.mock.calls.length === 1, 'the hand-over under way');

    // Stop, then the computer takes the turn: it has not started it yet.
    await w.h.service.haltRoom(room.id, w.h.viewer);
    answer({ answer: { accepted: true } });
    await hops();
    expect(w.runOf(room)?.status).toBe('cancelled');
    expect(w.h.service.promoteHold(room.id, w.ana, w.h.viewer)).toBe(false);
    await w.h.record.worker.runOnce();
    await hops();
    expect(w.runOf(room)?.startedAt ?? null).toBeNull();
  });

  it('a run Stop caught while starting that comes back in line builds nothing (a runtime turn, a restart)', async () => {
    const runner = gatedRunner();
    const w = boot(runner, { count: 1, debounceMs: 60_000 });
    const room = w.rooms[0]!;
    w.ask(room);
    await hops();
    const { store, port } = w.h.record;
    // Its launch began, in this process; Stop lands before its turn did (the saved request).
    holdRun(w.runOf(room)!.id);
    store.move(w.runOf(room)!, 'starting', store.lease());
    await port.stop(w.runOf(room)!.id);
    expect(w.runOf(room)?.endingDetail.stopRequests?.[0]?.via).toBe('stop');
    // Then it is put back in line, as a runtime's own turn or a restart does.
    store.move(w.runOf(room)!, 'queued', { ownerEpoch: null, leaseUntil: null });
    releaseRun(w.runOf(room)!.id);
    w.h.record.effects.reopenStartOf(w.runOf(room)!.id, 0);
    await w.h.record.worker.runOnce();
    await hops();
    expect(runner.turns).toHaveLength(0);
    expect(w.runOf(room)).toMatchObject({ status: 'cancelled' });
    expect(w.runOf(room)?.endingDetail.cancelledBecause).toBe('halted');
    expect(w.h.service.promoteHold(room.id, w.ana, w.h.viewer)).toBe(false);
  });

  it('a member removed while their turn is handed over never gets it (DOR-5564)', async () => {
    const runner = gatedRunner();
    const w = boot(runner, { count: 1 });
    const room = w.rooms[0]!;
    let answer!: (result: HandOverResult) => void;
    const handOver = vi
      .spyOn(w.h.computer!, 'handOver')
      .mockImplementationOnce(() => new Promise<HandOverResult>((resolve) => (answer = resolve)));
    w.ask(room);
    await settleUntil(() => handOver.mock.calls.length === 1, 'the hand-over under way');

    // Removed, then the computer takes the turn: it has not started it yet.
    w.h.service.removeMember(room.id, w.h.viewer, w.ana);
    answer({ answer: { accepted: true } });
    await hops();
    const run = w.runOf(room)!;
    expect(run.status).toBe('cancelled');
    expect(run.endingDetail.cancelledBecause).toBe('left');
    expect(run.startedAt).toBeNull();
    await w.h.service.triggersIdle();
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
    expect(await w.h.service.haltRoom(room.id, w.h.viewer)).toBe(1);
    placed();
    await hops(50);
    await w.h.record.worker.runOnce();
    await hops(50);
    expect(runner.turns).toHaveLength(0);
    expect(w.runOf(room)?.status).toBe('cancelled');
    await w.h.service.triggersIdle();
  });
});
