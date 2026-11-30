/**
 * Who else holds a member's place (T10b, architect review): an aside or a hand
 * re-seat never takes over a member whose last frame still holds its claim or
 * whose run holds its slot, and a moved session's fresh chat at home keeps the
 * place its run gave up.
 *
 * Driven like `room-waiting-runs.test.ts`: the real room service, run record,
 * admission and slots, with the turn scripted.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { agentKey, type ActiveClaim } from '../room-claims.js';
import type { RoomTriggerDispatcher } from '../room-trigger.js';
import { gatedRunner, settleUntil } from './room-test-harness.js';
import { boot, hops, type World } from './room-waiting-runs.fixtures.js';

afterEach(() => {
  vi.restoreAllMocks();
});

/** The room's trigger dispatcher, for the slots and the claim map. */
function triggersOf(w: World): RoomTriggerDispatcher {
  return (w.h.service as unknown as { triggers: RoomTriggerDispatcher }).triggers;
}

/** A claim held for Ana in a room by a frame that is still finishing. */
function lingeringClaim(w: World, roomId: string): ActiveClaim {
  return {
    roomId,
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
}

describe('a member’s place, held by something other than its waiting run', () => {
  it('an aside while the member’s last frame still holds its claim is busy, and the claim stays', async () => {
    const w = boot(gatedRunner(), { count: 1 });
    const room = w.rooms[0]!;
    const triggers = triggersOf(w);
    const claim = lingeringClaim(w, room.id);
    triggers.claimed.set(agentKey(room.id, w.ana), claim);
    const entry = w.ask(room, 'a status line');
    const answer = await triggers.askAside({
      room: w.h.store.getRoom(room.id)!,
      entry,
      authorId: w.ana,
      prompt: 'welcome back',
    });
    expect(answer.outcome).toBe('busy');
    expect(triggers.claimed.get(agentKey(room.id, w.ana))).toBe(claim);
  });

  it('a hand re-seat while the member’s run holds its slot, not yet claimed, says it is working', async () => {
    const w = boot(gatedRunner(), { count: 1 });
    const room = w.rooms[0]!;
    const triggers = triggersOf(w);
    triggers.slots.take('a-run-let-go', {
      roomId: room.id,
      authorId: w.ana,
      agentPath: '/agents/ana',
    });
    await expect(
      triggers.reseatByHand(
        w.h.store.getRoom(room.id)!,
        { authorId: w.ana, agentPath: '/agents/ana', displayName: 'Ana' },
        w.h.human,
        undefined
      )
    ).rejects.toMatchObject({ code: 'AGENT_WORKING' });
  });

  it('a moved session’s fresh chat at home keeps the place, so another room waits', async () => {
    const runner = gatedRunner();
    const w = boot(runner);
    const [a, b] = w.rooms;
    vi.spyOn(w.h.computer!, 'handOver').mockResolvedValueOnce({
      answer: { refused: 'room_session_moved' },
    });
    w.ask(a!);
    await settleUntil(() => runner.holdsFor(w.ana) === 1, 'Ana’s fresh chat at home running');
    expect(w.runOf(a!)!.status).toBe('cancelled');
    w.ask(b!);
    await settleUntil(() => w.runOf(b!)?.waitReason === 'agent_busy', 'room B waiting on a place');
    await hops();
    expect(runner.holdsFor(w.ana)).toBe(1);

    runner.releaseAll();
    await settleUntil(() => runner.turns.length === 2, 'room B’s turn once the place frees');
    runner.releaseAll();
    await w.h.service.triggersIdle();
  });
});
