/**
 * Stop that lands while the room's runner is still before its hand-over
 * (DOR-5555): an aside, a hand-off seat turn, a hand-off's ending, or a
 * trigger's waiting run. The halt's interrupt finds no turn yet and owes the
 * stop; the runner then hands nothing over, so the stopped turn does no work
 * at all, and a trigger's run is taken back.
 */
import { describe, expect, it, vi } from 'vitest';
import { createSessionRoomTurnRunner } from '../room-turn-runner.js';
import type { RoomTurnDoor } from '../turn-door/door.js';
import { agentLookupFor, createRoomHarness } from './room-test-harness.js';
import { ANA, useRealRoomTurnDoor } from './room-real-door.fixture.js';

const world = useRealRoomTurnDoor();

/** A door that records what reaches it. */
function door() {
  return {
    handOver: vi.fn<RoomTurnDoor['handOver']>(),
    watchSessionEvents: vi.fn<RoomTurnDoor['watchSessionEvents']>(() => () => undefined),
    stopTurn: vi.fn<RoomTurnDoor['stopTurn']>(async () => undefined),
    waitsOnPerson: () => false,
    withdraw: vi.fn<RoomTurnDoor['withdraw']>(() => true),
  } satisfies RoomTurnDoor;
}

/** One room turn's request, as an aside or a hand-off seat turn builds it. */
function request(trigger?: { runId: string }) {
  const h = createRoomHarness({
    db: world.db,
    agents: agentLookupFor({ [ANA.home]: { name: 'ana', displayName: 'Ana' } }),
    record: world.record,
  });
  const room = h.service.createRoom(
    { kind: 'channel', title: 'Backend', members: [], agentPaths: [ANA.home] },
    h.viewer
  );
  const entry = h.service.post(room.id, h.viewer, { authorId: h.human, text: 'the handoff' });
  const authorId = h.authors.resolveAgent(ANA.home, 'ana').id;
  return {
    room: h.store.getRoom(room.id)!,
    authorId,
    agentPath: ANA.home,
    cwd: ANA.home,
    additionalDirectories: [],
    worktree: null,
    sessionId: 'a-seat-chat',
    entry,
    externalAuthor: false,
    prompt: 'carry on from the handoff',
    roomContext: { room: { id: room.id, kind: 'channel', name: 'Backend' } } as never,
    attachmentProjection: [],
    onWaiting: () => undefined,
    onActivity: () => undefined,
    onSessionBound: () => undefined,
    ...(trigger ? { runId: trigger.runId, handOver: vi.fn() } : {}),
  };
}

describe('Stop before the runner hands its turn over', () => {
  it.each([
    ['an aside, a hand-off seat turn or a hand-off ending', undefined],
    ['a trigger’s waiting run', { runId: '01KSTOPBEFOREHANDOVER00000' }],
  ])('%s: nothing is handed over, and a run is taken back', async (_shape, trigger) => {
    const port = door();
    const runner = createSessionRoomTurnRunner({}, () => port);
    const asked = request(trigger);
    // The halt's interrupt lands while the runner is in its first await.
    const running = runner.run(asked);
    const receipt = await runner.interrupt({ sessionId: 'a-seat-chat', agentPath: ANA.home });
    expect(receipt.outcome).toBe('not-running');
    const result = await running;

    expect(port.handOver).not.toHaveBeenCalled();
    if (trigger) {
      expect(asked.handOver).not.toHaveBeenCalled();
      expect(port.withdraw).toHaveBeenCalledWith(trigger.runId, 'halted');
    } else {
      expect(port.withdraw).not.toHaveBeenCalled();
    }
    expect(result).toMatchObject({ text: null, unanswered: 'busy' });
    expect(world.runtime.sendMessage).not.toHaveBeenCalled();
  });
});
