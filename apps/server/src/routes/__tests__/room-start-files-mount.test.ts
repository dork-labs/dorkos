/**
 * Giving a room files on the capability mount (DOR-4978): `rooms.start_files` at
 * `POST /api/rooms/{id}/repo` answers every caller what its deleted hand route did, on the REST
 * path and on `/invoke`, behind the room routes' own caller.
 *
 * The hand route is rebuilt here word for word on `roomRoute`
 * (`git show 91db21277c:apps/server/src/routes/room-files.ts`). The real git work, the archived
 * room and the switched-off setting are driven through the path in `rooms-repo.test.ts`.
 *
 * @vitest-environment node
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { noopLogger } from '@dorkos/shared/logger';
import { problem } from '@dorkos/http-kit';
import type { Test } from '@dorkos/test-utils/supertest';
import { composeRegistry, type CapabilityDomain } from '../../services/core/capabilities/index.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import {
  getRoomRepoService,
  getRoomService,
  RoomError,
  setRoomRepoService,
} from '../../services/rooms/index.js';
import { ROOM_REPO_EXISTS_CODE } from '../../services/rooms/repo/index.js';
import { announceFilesSetUp } from '../../services/rooms/repo/room-setup-capability.js';
import { roomStartFilesDoor } from '../../services/rooms/doors/room-start-files-door.js';
import { viewerOf } from '../../services/rooms/__tests__/room-viewers.js';
import type { ApiEnv } from '../../http/api-chain.js';
import { roomRoute } from '../room-route.js';
import { ANA_PATH, roomAuthorInstall, type CallerKind } from './room-author-harness.js';
import { installProgramReach } from '../../lib/program-reach/program-reach.js';
import { everyKeyReachesAll } from '../../lib/program-reach/__tests__/program-fixture.js';

/** The deleted hand route, as it was. */
function deletedHandRoute(): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>();
  router.post('/:id/repo', (c) =>
    roomRoute(c, 'POST /:id/repo', async (caller) => {
      const person = caller();
      const roomId = c.req.param('id');
      const result = await getRoomRepoService().enable(roomId, caller.viewer());
      if (!result.created) {
        return problem(c, ROOM_REPO_EXISTS_CODE, {
          detail: 'This room already has files of its own.',
          extensions: { repo: result.repo },
        });
      }
      announceFilesSetUp(getRoomService(), roomId, person.displayName);
      return c.json({ repo: result.repo }, 201);
    })
  );
  return router;
}

const install = roomAuthorInstall(() => {
  const domains: CapabilityDomain[] = [{ name: 'rooms', capabilities: [roomStartFilesDoor] }];
  const registry = composeRegistry(domains, {
    logger: noopLogger,
    roomDeps: { rooms: getRoomService() } as never,
  });
  return [
    {
      path: '/',
      routes: createCapabilityHttpRoutes({
        registry: () => registry,
        capabilities: [roomStartFilesDoor],
      }),
    },
    { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry) },
    { path: '/api/twin', routes: deletedHandRoute() },
  ];
});

/** Room A: the owner and Ana's seat. Room B: the owner only. */
const room = { A: '', B: '' };
let owner = '';

beforeAll(() => {
  const service = getRoomService();
  owner = service.authorRegistry.bindOwner(install.ownerId()).id;
  const create = (title: string, agentPaths: string[]) =>
    service.createRoom(
      { kind: 'channel', title, members: [], agentPaths },
      viewerOf(service, owner)
    ).id;
  room.A = create('Release train', [ANA_PATH]);
  room.B = create('Owner notes', []);
});

/** What the room's files service answers next. */
let next: 'makes' | 'has' | 'breaks' | 'off' = 'makes';
let enabled = 0;

const repoOf = (roomId: string) => ({
  roomId,
  mode: 'owned',
  createdAt: '2026-01-02T03:04:05.000Z',
  createdBy: 'author-1',
  defaultBranch: 'main',
  caps: { maxFileBytes: 1, maxRepoBytes: 2, maxRoomMdBytes: 3 },
  lastMergeSeq: null,
});

beforeEach(() => {
  // Spec right, setup changes (§8.7): this file tests the door's own answer to a key.
  everyKeyReachesAll();
  enabled = 0;
  // A stand-in for the git work alone: membership is the room's own answer.
  setRoomRepoService({
    enable: async (roomId: string, viewer: never) => {
      getRoomService().requireMembership(roomId, viewer);
      if (next === 'off') throw new RoomError('ROOM_REPOS_DISABLED', 'Room files are off.');
      if (next === 'breaks') throw new Error('EACCES /made/up/secret/path');
      enabled += 1;
      return { created: next === 'makes', repo: repoOf(roomId) };
    },
  } as never);
});
afterEach(() => installProgramReach(null));

const KIND: Record<string, CallerKind> = {
  owner: 'person, login on',
  'person, login off': 'person, login off',
  'agent seat': 'verified agent',
  'program key': 'program key',
  network: 'network',
  unverified: 'unverified token',
};
const ROWS = [...Object.keys(KIND), 'revoked agent', 'program key, login off'];

function ask(row: string, url: string): Test {
  if (row === 'revoked agent') return install.asRevokedAgent('post', url);
  if (row === 'program key, login off') return install.asProgramKeyLoginOff('post', url);
  return install.as(KIND[row]!, 'post', url);
}

/** One call through a door, with the lines it posted in the room. */
async function call(door: 'hand' | 'rest' | 'invoke', row: string, roomId: string) {
  const lines = () =>
    getRoomService()
      .listEntries(roomId, viewerOf(getRoomService(), owner), { limit: 200 })
      .filter((entry) => entry.kind === 'notice')
      .map((entry) => JSON.stringify(entry.body));
  const before = lines().length;
  const res =
    door === 'invoke'
      ? await ask(row, '/api/capabilities/rooms.start_files/invoke').send({ roomId })
      : await ask(row, `${door === 'hand' ? '/api/twin' : '/api/rooms'}/${roomId}/repo`);
  return { status: res.status, body: res.body, posted: lines().slice(before) };
}

describe('rooms.start_files answers as its hand route did', () => {
  it.each(
    ROWS.filter((row) => row !== 'network').flatMap((row) =>
      (['A', 'B'] as const).flatMap((name) =>
        (['makes', 'has', 'breaks', 'off'] as const).map((answer) => [row, name, answer] as const)
      )
    )
  )('%s, room %s, a service that %s', async (row, name, answer) => {
    next = answer;
    const hand = await call('hand', row, room[name]);
    const rest = await call('rest', row, room[name]);
    const invoke = await call('invoke', row, room[name]);
    expect(rest).toEqual(hand);
    expect(invoke).toEqual(hand.status === 201 ? { ...hand, status: 200 } : hand);
    expect(JSON.stringify([hand, rest, invoke])).not.toContain('secret');

    if (row === 'owner' || (row === 'agent seat' && name === 'A')) {
      expect(hand.status).toBe({ makes: 201, has: 409, breaks: 500, off: 409 }[answer]);
      // The files the room has come back both times; the line only when they are new.
      if (answer === 'makes' || answer === 'has') {
        expect(hand.body.repo).toEqual(repoOf(room[name]));
      }
      expect(hand.posted).toHaveLength(answer === 'makes' ? 1 : 0);
    }
    if (row === 'agent seat' && name === 'B') {
      expect([hand.status, hand.body.code]).toEqual([404, 'room_not_found']);
    }
    if (row === 'unverified' || row === 'revoked agent') expect(hand.status).toBe(401);
  });

  it('refuses a network sign-in on both doors, and makes nothing', async () => {
    next = 'makes';
    for (const door of ['rest', 'invoke'] as const) {
      const answer = await call(door, 'network', room.A);
      expect([answer.status, answer.body.code]).toEqual([403, 'not_from_network']);
      expect(answer.posted).toEqual([]);
    }
    expect(enabled).toBe(0);
  });
});
