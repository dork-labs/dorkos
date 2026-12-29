/**
 * G8b PR 5 (spec `member-checks` V12): the fuller room-error wording is asked of the caller's
 * viewer, lazily. The viewer is made only for the one refusal whose wording it changes; a viewer
 * that throws, or no caller at all, gets the plain wording. And `isOwnerCaller` is left only
 * where the plan keeps it.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import type { SpaceInCall } from '@dorkos/shared/permissions';
import {
  authorRoomViewer,
  type RoomViewer,
} from '../../services/core/member-checks/member-gate.js';
import { RoomError, RoomRepoConfigUnsafeError } from '../../services/rooms/index.js';
import { roomErrorResponse } from '../room-route.js';
import '../../__tests__/wire-member-directory.js';

const SPACE: SpaceInCall = { private: true };
const owner = () => authorRoomViewer({ authorId: 'au-owner', kind: 'human', account: null }, SPACE);
const agent = () => authorRoomViewer({ authorId: 'au-agent', kind: 'agent', account: null }, SPACE);
const unsafe = () =>
  new RoomRepoConfigUnsafeError('/made-up/rooms/r/repo/.git/config', ['core.fsmonitor']);

/** The detail and command a refusal answers with, through `roomErrorResponse`. */
async function answer(err: unknown, viewer?: () => RoomViewer) {
  const app = new Hono().get('/', (c) => roomErrorResponse(c, err, 'g8b', viewer));
  const body = (await (await app.request('/')).json()) as {
    detail: string;
    command?: string;
    extensions?: { command?: string };
  };
  return { detail: body.detail, command: body.command ?? body.extensions?.command };
}

describe('the error detail asks the viewer, lazily', () => {
  it('makes no viewer for a refusal whose wording no viewer changes', async () => {
    // Purpose: fails if the viewer is made for every refusal, which would read the member for nothing.
    let made = 0;
    await answer(new RoomError('ROOM_NOT_FOUND', 'No such room'), () => {
      made += 1;
      return owner();
    });
    expect(made).toBe(0);
  });

  it('makes it once for the unsafe git settings refusal, and tells only the owner in full', async () => {
    // Purpose: fails if the fuller wording reaches anyone the viewer says may not see it.
    let made = 0;
    const err = unsafe();
    const full = await answer(err, () => {
      made += 1;
      return owner();
    });
    expect(made).toBe(1);
    expect(full).toEqual({ detail: err.forOwner, command: err.command });
    expect(await answer(err, agent)).toEqual({ detail: err.forMember, command: undefined });
  });

  it('gives the plain wording when making the viewer throws, or when nobody was resolved', async () => {
    // Purpose: fails if a throw while asking, or no caller, gets the owner's wording.
    const err = unsafe();
    const plain = { detail: err.forMember, command: undefined };
    expect(
      await answer(err, () => {
        throw new Error('the member read failed');
      })
    ).toEqual(plain);
    expect(await answer(err)).toEqual(plain);
  });
});

describe('isOwnerCaller is left only where the plan keeps it', () => {
  it('is named in room-error-response.ts and mini-app-caller-doors.ts alone', () => {
    // Purpose: fails if a room site goes back to asking the owner account for the error detail.
    const server = fileURLToPath(new URL('../../', import.meta.url));
    const hits = execFileSync('git', ['grep', '-l', 'isOwnerCaller', '--', '.'], {
      cwd: server,
      encoding: 'utf8',
    })
      .split('\n')
      .filter((path) => path !== '' && !path.includes('__tests__'));
    expect(hits.sort()).toEqual([
      'routes/mini-app-caller-doors.ts',
      'routes/room-error-response.ts',
    ]);
    expect(readFileSync(`${server}routes/room-route.ts`, 'utf8')).not.toMatch(/isOwnerCaller/);
  });
});
