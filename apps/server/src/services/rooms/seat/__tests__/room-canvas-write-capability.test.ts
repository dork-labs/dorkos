/**
 * Security's room rule for the browser seat's room write and the folder read
 * before it (spec `computer-side-starts-alone` §5.11): the author is the outer
 * caller's own identity, never an input, and a room the caller is not in is
 * refused before any folder is read, any file copied or any writer called.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setRoomRepoService, setRoomService } from '../../index.js';
import {
  agentLookupFor,
  createRoomHarness,
  scriptedRunner,
  type RoomHarness,
} from '../../__tests__/room-test-harness.js';
import { applyRoomCanvasCommandCapability as capability } from '../room-canvas-write-capability.js';
import { readRoomCanvasFoldersCapability as folders } from '../room-canvas-folders-capability.js';
import { setSeatRoomTurnReader } from '../seat-room-turn.js';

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
    cwd: identity?.agentPath ?? '/projects/scratch',
    ...(identity ? { identity } : {}),
  });
}

/** The server's record of the chat's room turn, as the trigger writes it. */
let recorded: { roomId: string; turnId: string; cwd?: string } | undefined;
const write = (input: unknown, identity?: ReturnType<typeof identityOf>) =>
  inner(capability, input, identity);

describe('rooms.apply_canvas_command', () => {
  let harness: RoomHarness;
  let shared: string;
  let bosOwn: string;
  const repoPathFor = vi.fn((roomId: string) => `/made-up/rooms/${roomId}/repo`);

  beforeEach(() => {
    recorded = undefined;
    setSeatRoomTurnReader((sessionId) => (sessionId === 'chat-demo' ? recorded : undefined));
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

  afterEach(() => setSeatRoomTurnReader(undefined));

  it.each([
    ['a room turn', true],
    ['a targeted write', false],
  ])('writes %s as the calling identity, whatever author the input names', async (_n, turn) => {
    if (turn) recorded = { roomId: shared, turnId: 'turn-1' };
    const bo = harness.authors.resolveAgent(BO, 'Bo').id;
    const answer = await write(
      { roomId: shared, command: OPEN, authorId: bo },
      identityOf(ANA, 'Ana')
    );
    expect(answer).toMatchObject({ kind: 'applied' });
    const [document] = harness.service.canvas.list(shared);
    expect(document?.authorId).toBe(harness.authors.resolveAgent(ANA, 'Ana').id);
  });

  it.each([
    ['a room turn', true],
    ['a targeted write', false],
  ])('refuses %s to a room the caller is not in, and touches nothing', async (_n, turn) => {
    if (turn) recorded = { roomId: bosOwn, turnId: 'turn-1' };
    const apply = vi.spyOn(harness.service.canvas, 'apply');
    const targeted = vi.spyOn(harness.service.canvas, 'applyTargeted');
    await expect(
      write({ roomId: bosOwn, command: OPEN }, identityOf(ANA, 'Ana'))
    ).rejects.toMatchObject({ payload: { code: 'ROOM_NOT_FOUND' } });
    // Not its writer: membership is asked first.
    expect(apply).not.toHaveBeenCalled();
    expect(targeted).not.toHaveBeenCalled();
    expect(harness.service.canvas.list(bosOwn)).toEqual([]);
  });

  it('refuses a caller with no identity: a room turn as no member, a targeted write by name', async () => {
    recorded = { roomId: shared, turnId: 'turn-1' };
    await expect(write({ roomId: shared, command: OPEN })).rejects.toMatchObject({
      payload: { code: 'ROOM_NOT_FOUND' },
    });
    recorded = undefined;
    expect(await write({ roomId: shared, command: OPEN })).toMatchObject({
      kind: 'refused',
      reason: expect.stringContaining('This session is not an agent'),
    });
    expect(harness.service.canvas.list(shared)).toEqual([]);
  });

  it('ignores a turn, folder or copy the input names, and writes on the recorded turn', async () => {
    recorded = { roomId: shared, turnId: 'turn-recorded', cwd: '/agents/ana/rooms/backend' };
    const apply = vi.spyOn(harness.service.canvas, 'apply');
    const targeted = vi.spyOn(harness.service.canvas, 'applyTargeted');
    const forged = { cwd: '/etc', worktree: '/etc/copy', turn: { turnId: 'turn-forged' } };
    await write({ roomId: shared, command: OPEN, ...forged }, identityOf(ANA, 'Ana'));
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply.mock.calls[0]![0]).toMatchObject({
      turnId: 'turn-recorded',
      cwd: '/agents/ana/rooms/backend',
    });
    expect(apply.mock.calls[0]![0]).not.toHaveProperty('worktree');
    // With no recorded turn, a forged turn does not make a targeted write a turn's own.
    recorded = undefined;
    await write({ roomId: shared, command: OPEN, ...forged }, identityOf(ANA, 'Ana'));
    expect(targeted).toHaveBeenCalledTimes(1);
    for (const [call] of apply.mock.calls) expect(call.turnId).not.toBe('turn-forged');
    expect(targeted.mock.calls[0]![0]).toMatchObject({ cwd: ANA });
    expect(targeted.mock.calls[0]![0]).not.toHaveProperty('worktree');
  });

  it('refuses a protected file before anything is copied or written', async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'seat-protected-')));
    const dork = path.join(root, 'home', '.dork');
    fs.mkdirSync(dork, { recursive: true });
    fs.writeFileSync(path.join(dork, 'host.key'), 'made-up-secret');
    vi.stubEnv('HOME', path.join(root, 'home'));
    vi.stubEnv('DORK_HOME', dork);
    try {
      recorded = { roomId: shared, turnId: 'turn-1', cwd: dork };
      const apply = vi.spyOn(harness.service.canvas, 'apply');
      const answer = await write(
        {
          roomId: shared,
          command: { action: 'open_canvas', content: { type: 'file', sourcePath: 'host.key' } },
        },
        identityOf(ANA, 'Ana')
      );
      expect(answer).toMatchObject({ kind: 'refused' });
      expect(JSON.stringify(answer)).not.toContain('made-up-secret');
      expect(apply).not.toHaveBeenCalled();
      expect(fs.readdirSync(root)).toEqual(['home']);
    } finally {
      vi.unstubAllEnvs();
      fs.rmSync(root, { recursive: true, force: true });
    }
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
