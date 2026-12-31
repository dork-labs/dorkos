/**
 * The production room runner notes who started a room turn's chain before it hands the turn over,
 * so the level seam records it as the turn starts (DOR-5645). A request that says nothing reads
 * as `unknown`, and a note never outlives the turn it was made for.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import { createSessionRoomTurnRunner } from '../room-turn-runner.js';
import type { RoomTurnDoor } from '../turn-door/door.js';
import type { ChainOrigin } from '@dorkos/shared/turn-start-carries';
import {
  chainOriginOf,
  liveChainOriginOf,
  noteSeatBornHere,
  resetChainOrigins,
} from '../../core/turn-power/turn-start-marks.js';
import { recordTurnLevels } from '../../core/turn-power/turn-levels.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../runtimes/claude-code/runtime-constants.js';
import { agentLookupFor, createRoomHarness } from './room-test-harness.js';
import { ANA, useRealRoomTurnDoor } from './room-real-door.fixture.js';
import { everOutsideOf, setEverOutsideDb } from '../../core/turn-power/mark-record/ever-outside.js';

const world = useRealRoomTurnDoor();

/** The level seam the turn starts on once it is handed over. */
const seam = recordTurnLevels(
  {
    type: 'claude-code',
    getCapabilities: () => CLAUDE_CODE_CAPABILITIES,
    async *sendMessage() {
      yield { type: 'done', data: {} } as StreamEvent;
    },
  } as unknown as AgentRuntime,
  () => null
);

/** A door that starts the handed-over turn on the seam, then reports it refused. */
function door(): RoomTurnDoor {
  return {
    handOver: vi.fn<RoomTurnDoor['handOver']>(async (input, { runId }) => {
      const roomTurn = {
        roomId: 'room',
        authorId: 'ana',
        turnId: input.room!.turnId,
        firstTurn: true as const,
      };
      for await (const _event of seam.sendMessage(input.sessionId!, 'hi', { roomTurn })) {
        // drain
      }
      return { kind: 'refused', runId, reason: 'busy' } as never;
    }),
    watchSessionEvents: vi.fn<RoomTurnDoor['watchSessionEvents']>(() => () => undefined),
    stopTurn: vi.fn<RoomTurnDoor['stopTurn']>(async () => undefined),
    waitsOnPerson: () => false,
    withdraw: vi.fn<RoomTurnDoor['withdraw']>(() => true),
  };
}

let rooms = 0;

/** One room turn's request on a seat chat, carrying the origins the room worked out. */
function request(sessionId: string, savedOrigin?: ChainOrigin, chainOrigin = savedOrigin) {
  const h = createRoomHarness({
    db: world.db,
    agents: agentLookupFor({ [ANA.home]: { name: 'ana', displayName: 'Ana' } }),
    record: world.record,
  });
  const room = h.service.createRoom(
    { kind: 'channel', title: `Backend ${(rooms += 1)}`, members: [], agentPaths: [ANA.home] },
    h.viewer
  );
  const entry = h.service.post(room.id, h.viewer, { authorId: h.human, text: 'ship it' });
  return {
    room: h.store.getRoom(room.id)!,
    authorId: h.authors.resolveAgent(ANA.home, 'ana').id,
    agentPath: ANA.home,
    cwd: ANA.home,
    additionalDirectories: [],
    worktree: null,
    sessionId,
    entry,
    externalAuthor: false,
    ...(savedOrigin !== undefined ? { savedOrigin } : {}),
    ...(chainOrigin !== undefined ? { chainOrigin } : {}),
    prompt: 'ship it',
    roomContext: { room: { id: room.id, kind: 'channel', name: 'Backend' } } as never,
    attachmentProjection: [],
    onWaiting: () => undefined,
    onActivity: () => undefined,
    onSessionBound: () => undefined,
  };
}

/** The door reports every turn refused once it has started it; the runner says so by throwing. */
function refused(error: unknown) {
  expect(String(error)).toContain('refused');
}

afterEach(() => resetChainOrigins());

describe('the room runner and who started the chain', () => {
  it.each([
    ['team', 'team'],
    ['stranger', 'stranger'],
    ['nothing', undefined],
  ] as const)('a turn whose room worked out %s starts with it', async (_label, origin) => {
    const port = door();
    // The launch notes a new seat as born here (`room-launch.ts`); the door here is a stand-in.
    noteSeatBornHere('seat-chat');
    await createSessionRoomTurnRunner({}, () => port)
      .run(request('seat-chat', origin))
      .catch(refused);
    expect(port.handOver).toHaveBeenCalled();
    expect(chainOriginOf('seat-chat')).toBe(origin ?? 'unknown');
    expect(liveChainOriginOf('seat-chat')).toBe(origin ?? 'unknown');
  });

  it("a later turn the room said nothing about does not inherit an earlier one's team", async () => {
    const port = door();
    const runner = createSessionRoomTurnRunner({}, () => port);
    await runner.run(request('seat-chat-2', 'team')).catch(refused);
    await runner.run(request('seat-chat-2')).catch(refused);
    expect(chainOriginOf('seat-chat-2')).toBe('unknown');
    expect(liveChainOriginOf('seat-chat-2')).toBe('unknown');
  });

  it('keeps what the room saved apart from what this process alone kept', async () => {
    noteSeatBornHere('seat-chat-3');
    await createSessionRoomTurnRunner({}, () => door())
      .run(request('seat-chat-3', 'team', 'unknown'))
      .catch(refused);
    expect(chainOriginOf('seat-chat-3')).toBe('team');
    expect(liveChainOriginOf('seat-chat-3')).toBe('unknown');
  });

  it('the seat’s saved record holds what the room handed the turn before it starts', async () => {
    setEverOutsideDb(world.db);
    try {
      const page = { kind: 'web' as const, host: 'example.com' };
      const port = door();
      let atHandOver: unknown;
      vi.mocked(port.handOver).mockImplementation(async (input, { runId }) => {
        atHandOver = everOutsideOf(input.sessionId!);
        return { kind: 'refused', runId, reason: 'busy' } as never;
      });
      const runner = createSessionRoomTurnRunner({}, () => port);
      await runner.run({ ...request('seat-chat-3'), everOutside: [page] }).catch(refused);
      expect(atHandOver).toEqual([page]);
      await runner.run(request('seat-chat-4')).catch(refused);
      expect(atHandOver).toEqual([]);
    } finally {
      setEverOutsideDb(undefined);
    }
  });
});
