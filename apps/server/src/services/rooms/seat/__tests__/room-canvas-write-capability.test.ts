/**
 * Security's room rule for the browser seat's room write and the folder read
 * before it (spec `computer-side-starts-alone` §5.11): the author is the outer
 * caller's own identity, never an input, and a room the caller is not in is
 * refused before any folder is read, any file copied or any writer called.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setRoomRepoService, setRoomService } from '../../index.js';
import {
  agentLookupFor,
  createRoomHarness,
  scriptedRunner,
  type RoomHarness,
} from '../../__tests__/room-test-harness.js';
import { applyRoomCanvasCommandCapability as capability } from '../room-canvas-write-capability.js';
import { readRoomCanvasFoldersCapability as folders } from '../room-canvas-folders-capability.js';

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
const OPEN = { action: 'open_canvas', content: { type: 'json', data: {}, title: 'notes' } };

/** Run an inner call as the tools port would, input parsed by its own schema. */
function inner(
  of: typeof capability | typeof folders,
  input: unknown,
  identity?: ReturnType<typeof identityOf>
) {
  return of.invoke({} as never, of.input.parse(input) as never, {
    sessionId: 'chat-demo',
    subCallOf: 'call-demo',
    ...(identity ? { identity } : {}),
  });
}
const write = (input: unknown, identity?: ReturnType<typeof identityOf>) =>
  inner(capability, input, identity);

describe('rooms.apply_canvas_command', () => {
  let harness: RoomHarness;
  let shared: string;
  let bosOwn: string;
  const repoPathFor = vi.fn((roomId: string) => `/made-up/rooms/${roomId}/repo`);

  beforeEach(() => {
    harness = createRoomHarness({ agents, runner: scriptedRunner(() => null) });
    setRoomService(harness.service);
    repoPathFor.mockClear();
    setRoomRepoService({ repoPathFor } as never);
    shared = harness.service.createRoom(
      { kind: 'channel', title: 'Backend', members: [], agentPaths: [ANA, BO] },
      harness.viewer
    ).id;
    bosOwn = harness.service.createRoom(
      { kind: 'channel', title: 'Design', members: [], agentPaths: [BO] },
      harness.viewer
    ).id;
  });

  it.each([
    ['a room turn', { turn: { turnId: 'turn-1' } }],
    ['a targeted write', {}],
  ])('writes %s as the calling identity, whatever author the input names', async (_n, extra) => {
    const bo = harness.authors.resolveAgent(BO, 'Bo').id;
    const answer = await write(
      { roomId: shared, command: OPEN, authorId: bo, ...extra },
      identityOf(ANA, 'Ana')
    );
    expect(answer).toMatchObject({ kind: 'applied' });
    const [document] = harness.service.canvas.list(shared);
    expect(document?.authorId).toBe(harness.authors.resolveAgent(ANA, 'Ana').id);
  });

  it.each([
    ['a room turn', { turn: { turnId: 'turn-1' } }],
    ['a targeted write', {}],
  ])('refuses %s to a room the caller is not in, and touches nothing', async (_n, extra) => {
    const apply = vi.spyOn(harness.service.canvas, 'apply');
    const targeted = vi.spyOn(harness.service.canvas, 'applyTargeted');
    await expect(
      write({ roomId: bosOwn, command: OPEN, ...extra }, identityOf(ANA, 'Ana'))
    ).rejects.toMatchObject({ payload: { code: 'ROOM_NOT_FOUND' } });
    // Not its writer: membership is asked first.
    expect(apply).not.toHaveBeenCalled();
    expect(targeted).not.toHaveBeenCalled();
    expect(harness.service.canvas.list(bosOwn)).toEqual([]);
  });

  it('refuses a caller with no identity: a room turn as no member, a targeted write by name', async () => {
    await expect(
      write({ roomId: shared, command: OPEN, turn: { turnId: 'turn-1' } })
    ).rejects.toMatchObject({ payload: { code: 'ROOM_NOT_FOUND' } });
    expect(await write({ roomId: shared, command: OPEN })).toMatchObject({
      kind: 'refused',
      reason: expect.stringContaining('This session is not an agent'),
    });
    expect(harness.service.canvas.list(shared)).toEqual([]);
  });

  it('names a room’s shared folder to a member, and reads no path for anybody else', async () => {
    expect(await inner(folders, { roomId: shared }, identityOf(ANA, 'Ana'))).toEqual({
      repo: `/made-up/rooms/${shared}/repo`,
    });
    repoPathFor.mockClear();
    await expect(inner(folders, { roomId: bosOwn }, identityOf(ANA, 'Ana'))).rejects.toMatchObject({
      payload: { code: 'ROOM_NOT_FOUND' },
    });
    await expect(inner(folders, { roomId: shared })).rejects.toMatchObject({
      payload: { code: 'ROOM_NOT_FOUND' },
    });
    expect(repoPathFor).not.toHaveBeenCalled();
  });
});
