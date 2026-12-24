/**
 * Security's room rule for the browser seat's room-side inner calls (spec
 * `computer-side-starts-alone` §5.11): the author is the outer caller's own
 * identity, never an input, and a room the caller is not a member of is
 * refused before anything is read.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setRoomService } from '../../index.js';
import {
  agentLookupFor,
  createRoomHarness,
  scriptedRunner,
  type RoomHarness,
} from '../../__tests__/room-test-harness.js';
import { roomsSeatDomain } from '../room-canvas-state-capability.js';

const ANA = '/agents/ana';
const BO = '/agents/bo';
const agents = agentLookupFor({
  [ANA]: { name: 'ana', displayName: 'Ana', responseMode: 'always' },
  [BO]: { name: 'bo', displayName: 'Bo', responseMode: 'always' },
});
const identityOf = (agentPath: string, displayName: string) => ({
  agentPath,
  displayName,
  createdAt: '2026-01-01T00:00:00.000Z',
});
const capability = roomsSeatDomain.capabilities[0]!;

/** Run the inner read as the tools port would, input parsed by its own schema. */
function read(input: unknown, identity?: ReturnType<typeof identityOf>) {
  return capability.invoke({} as never, capability.input.parse(input), {
    sessionId: 'chat-demo',
    subCallOf: 'call-demo',
    ...(identity ? { identity } : {}),
  });
}

describe('rooms.read_room_canvas_state', () => {
  let harness: RoomHarness;
  let shared: string;
  let bosOwn: string;
  let boDocument: string;

  beforeEach(() => {
    harness = createRoomHarness({ agents, runner: scriptedRunner(() => null) });
    setRoomService(harness.service);
    shared = harness.service.createRoom(
      { kind: 'channel', title: 'Backend', members: [], agentPaths: [ANA, BO] },
      harness.viewer
    ).id;
    bosOwn = harness.service.createRoom(
      { kind: 'channel', title: 'Design', members: [], agentPaths: [BO] },
      harness.viewer
    ).id;
    const bo = harness.authors.resolveAgent(BO, 'Bo').id;
    const applied = harness.service.canvas.apply({
      roomId: shared,
      authorId: bo,
      turnId: 'turn-bo',
      command: {
        action: 'open_canvas',
        content: { type: 'json', data: {}, title: 'Bo’s notes' },
      },
    });
    if (!applied.applied) throw new Error('the harness accepts a member’s write');
    boDocument = applied.documentId;
  });

  it('ignores an authorId in its input and reads as the calling identity', async () => {
    const answer = await read(
      { roomId: shared, authorId: harness.authors.resolveAgent(BO, 'Bo').id },
      identityOf(ANA, 'Ana')
    );
    // Bo put the only document there; Ana, the caller, put none.
    expect(answer).toMatchObject({ kind: 'state', yourLastDocumentId: null });
    expect(await read({ roomId: shared }, identityOf(BO, 'Bo'))).toMatchObject({
      yourLastDocumentId: boDocument,
    });
  });

  it('refuses a room the caller is not a member of, and reads nothing', async () => {
    const list = vi.spyOn(harness.service.canvas, 'list');
    const viewers = vi.spyOn(harness.service.canvas, 'viewers');
    await expect(read({ roomId: bosOwn }, identityOf(ANA, 'Ana'))).rejects.toMatchObject({
      payload: { code: 'ROOM_NOT_FOUND' },
    });
    // No identity at all is no member of anything.
    await expect(read({ roomId: shared })).rejects.toMatchObject({
      payload: { code: 'ROOM_NOT_FOUND' },
    });
    expect(list).not.toHaveBeenCalled();
    expect(viewers).not.toHaveBeenCalled();
  });
});
