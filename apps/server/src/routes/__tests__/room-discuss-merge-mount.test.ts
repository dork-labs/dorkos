/**
 * Opening a canvas document's discussion and merging a room's work on the capability mount
 * (DOR-4978): `rooms.discuss_canvas_document` at `POST /api/rooms/{id}/canvas/{documentId}/thread`
 * and `rooms.merge_work` at `POST /api/rooms/{id}/repo/merge` answer every caller what their
 * deleted hand routes did, on the REST path and on `/invoke`, behind the room routes' own caller.
 *
 * The hand routes are rebuilt here word for word on `roomRoute`
 * (`git show 685c9b08d2:apps/server/src/routes/room-canvas.ts`, `room-files.ts`). Also held here:
 *
 * - The first call for a document answers `201` and the next `200`; `/invoke` answers both `200`.
 * - A network sign-in opens a discussion, as it makes every other canvas change, and never merges.
 * - Opening a discussion starts no agent's turn, through the mount, in a room whose agent answers
 *   everything.
 *
 * @vitest-environment node
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { noopLogger } from '@dorkos/shared/logger';
import { readJsonBody } from '@dorkos/http-kit';
import { MergeRoomRepoRequestSchema } from '@dorkos/shared/room-schemas';
import type { Test } from '@dorkos/test-utils/supertest';
import { composeRegistry, type CapabilityDomain } from '../../services/core/capabilities/index.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import {
  getRoomMergeService,
  getRoomService,
  RoomError,
  setRoomMergeService,
  setRoomService,
} from '../../services/rooms/index.js';
import { readRoomRepoConfig } from '../../services/rooms/repo/index.js';
import { roomCanvasThreadDoor } from '../../services/rooms/doors/room-canvas-thread-door.js';
import { roomMergeDoor } from '../../services/rooms/doors/room-merge-door.js';
import { viewerOf } from '../../services/rooms/__tests__/room-viewers.js';
import {
  agentLookupFor,
  createRoomHarness,
  scriptedRunner,
  settleUntil,
} from '../../services/rooms/__tests__/room-test-harness.js';
import type { ApiEnv } from '../../http/api-chain.js';
import { parseOrRefuse, roomRoute } from '../room-route.js';
import { ANA_PATH, roomAuthorInstall, type CallerKind } from './room-author-harness.js';
import { installProgramReach } from '../../lib/program-reach/program-reach.js';
import { everyKeyReachesAll } from '../../lib/program-reach/__tests__/program-fixture.js';

// Spec right, setup changes (§8.7): this file tests each door's own answer to a key, so its key reaches all chats.
beforeEach(() => everyKeyReachesAll());
afterEach(() => installProgramReach(null));

/** The two deleted hand routes, as they were. */
function deletedHandRoutes(): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>();
  router.post('/:id/canvas/:documentId/thread', (c) =>
    roomRoute(c, 'POST /:id/canvas/:documentId/thread', (caller) => {
      const callerId = caller().id;
      const room = getRoomService().requireMembership(c.req.param('id'), caller.viewer());
      if (room.archived) throw new RoomError('ROOM_ARCHIVED', 'This room is archived');
      const thread = getRoomService().canvas.discuss(
        c.req.param('id'),
        callerId,
        c.req.param('documentId')
      );
      return c.json(thread, thread.created ? 201 : 200);
    })
  );
  router.post('/:id/repo/merge', (c) =>
    roomRoute(c, 'POST /:id/repo/merge', async (caller) => {
      try {
        const viewer = caller.viewer();
        const body = parseOrRefuse(c, MergeRoomRepoRequestSchema, readJsonBody(c));
        if (body instanceof Response) return body;
        const result = await getRoomMergeService().merge(c.req.param('id'), viewer, {
          summary: body.summary,
          ...(body.worktree !== undefined ? { worktree: body.worktree } : {}),
        });
        return c.json(result, 200);
      } catch (err) {
        if (err instanceof RoomError && err.code === 'MERGE_IN_FLIGHT') {
          c.header('Retry-After', String(Math.ceil(readRoomRepoConfig().mergeQueueWaitMs / 1000)));
        }
        throw err;
      }
    })
  );
  return router;
}

function groups() {
  const domains: CapabilityDomain[] = [
    { name: 'rooms', capabilities: [roomCanvasThreadDoor, roomMergeDoor] },
  ];
  const registry = composeRegistry(domains, {
    logger: noopLogger,
    roomDeps: { rooms: getRoomService() } as never,
  });
  return [
    {
      path: '/',
      routes: createCapabilityHttpRoutes({
        registry: () => registry,
        capabilities: domains.flatMap((domain) => domain.capabilities),
      }),
    },
    { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry) },
    { path: '/api/twin', routes: deletedHandRoutes() },
  ];
}
const install = roomAuthorInstall(groups);

/** Room A: the owner and Ana's seat. Room B: the owner only. Room C: Ana's too, archived. */
const room = { A: '', B: '', C: '' };
/** The owner's author id in the install's rooms. */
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
  room.C = create('Last quarter', [ANA_PATH]);
});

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

/** What a door answered: status, body and the wait it names. */
async function answerOf(req: Test, body?: object) {
  const res = await (body ? req.send(body) : req);
  return { status: res.status, body: res.body, wait: res.headers['retry-after'] };
}

/** The same call through the hand route, the REST path and `/invoke`. */
const DOORS = {
  hand: (row: string, path: string, _id: string, _input: object, body?: object) =>
    answerOf(ask(row, `/api/twin/${path}`), body),
  rest: (row: string, path: string, _id: string, _input: object, body?: object) =>
    answerOf(ask(row, `/api/rooms/${path}`), body),
  invoke: (row: string, _path: string, id: string, input: object, body?: object) =>
    answerOf(ask(row, `/api/capabilities/${id}/invoke`), { ...input, ...body }),
} as const;

describe('rooms.discuss_canvas_document answers as its hand route did', () => {
  /** Open a new document's discussion twice through one door; the discussion's id is each document's own. */
  async function discussTwice(door: keyof typeof DOORS, row: string, roomId: string) {
    const service = getRoomService();
    const documentId = service.canvas.open(roomId, owner, {
      type: 'json',
      data: {},
      title: 'the plan',
    }).id;
    if (roomId === room.C) {
      service.updateRoom(roomId, viewerOf(service, owner), { archived: true });
    }
    const call = () =>
      DOORS[door](row, `${roomId}/canvas/${documentId}/thread`, 'rooms.discuss_canvas_document', {
        roomId,
        documentId,
      });
    const [first, second] = [await call(), await call()];
    if (roomId === room.C) {
      service.updateRoom(roomId, viewerOf(service, owner), { archived: false });
    }
    if (first.body.threadRootEntryId === undefined) return { first, second };
    // One discussion: the second call hands back the first's.
    expect(second.body.threadRootEntryId).toBe(first.body.threadRootEntryId);
    const shown = (answer: typeof first) => ({
      ...answer,
      body: { ...answer.body, threadRootEntryId: 'the discussion' },
    });
    return { first: shown(first), second: shown(second) };
  }

  it.each(ROWS.flatMap((row) => (['A', 'B', 'C'] as const).map((name) => [row, name] as const)))(
    '%s, room %s',
    async (row, name) => {
      const hand = await discussTwice('hand', row, room[name]);
      const rest = await discussTwice('rest', row, room[name]);
      const invoke = await discussTwice('invoke', row, room[name]);
      expect(rest).toEqual(hand);
      const opened = hand.first.status === 201;
      expect(invoke).toEqual(
        opened ? { first: { ...hand.first, status: 200 }, second: hand.second } : hand
      );
      if (opened) {
        expect(hand.first.body.created).toBe(true);
        expect(hand.second).toMatchObject({ status: 200, body: { created: false } });
      }
      if (row === 'agent seat') {
        // Any member may, an agent too; one who is not a member can't tell the room exists.
        expect([hand.first.status, hand.first.body.code]).toEqual(
          { A: [201, undefined], B: [404, 'room_not_found'], C: [409, 'room_archived'] }[name]
        );
      }
      // The network passes as the hand route let it: the mount says nothing first.
      if (row === 'owner' || row === 'network') expect(opened).toBe(name !== 'C');
      if (row === 'unverified' || row === 'revoked agent') expect(hand.first.status).toBe(401);
    }
  );

  it('answers a document that is not on this canvas 404 on every door', async () => {
    const input = { roomId: room.A, documentId: 'no-such-doc' };
    const path = `${room.A}/canvas/no-such-doc/thread`;
    const hand = await DOORS.hand('owner', path, '', {});
    expect(hand.status).toBe(404);
    expect(await DOORS.rest('owner', path, '', {})).toEqual(hand);
    expect(await DOORS.invoke('owner', '', 'rooms.discuss_canvas_document', input)).toEqual(hand);
  });
});

describe('rooms.merge_work answers as its hand route did', () => {
  /** What the merge service was asked, per call. */
  let asked: unknown[] = [];

  beforeEach(() => {
    asked = [];
    // A stand-in for the git work alone: membership is the room's own answer, a busy room and a
    // landed merge are the two answers a real repository would take minutes to stage. The real
    // service is driven through this path in `rooms-repo.test.ts`.
    setRoomMergeService({
      merge: async (roomId: string, viewer: never, input: { summary: string }) => {
        getRoomService().requireMembership(roomId, viewer);
        asked.push(input);
        if (input.summary === 'busy') {
          throw new RoomError('MERGE_IN_FLIGHT', 'Another merge is running. Try again shortly.');
        }
        return MERGED;
      },
    } as never);
  });
  const MERGED = {
    commit: 'a'.repeat(40),
    branch: 'agent/ana',
    files: 1,
    insertions: 2,
    deletions: 0,
    seq: 7,
  };

  const merge = (door: keyof typeof DOORS, row: string, roomId: string, body: object) =>
    DOORS[door](row, `${roomId}/repo/merge`, 'rooms.merge_work', { roomId }, body);

  const BODIES = {
    lands: { summary: 'Add the checklist', worktree: 'ana', extra: 'dropped' },
    busy: { summary: 'busy' },
    'says nothing': { summary: '' },
  };
  it.each(
    ROWS.filter((row) => row !== 'network').flatMap((row) =>
      (['A', 'B'] as const).flatMap((name) =>
        (Object.keys(BODIES) as (keyof typeof BODIES)[]).map((body) => [row, name, body] as const)
      )
    )
  )('%s, room %s, a merge that %s', async (row, name, body) => {
    // An agent merges its own copy; one that names a copy is in `rooms/room-merge-permission.test.ts`.
    const sent = { ...BODIES[body], ...(row === 'agent seat' ? { worktree: undefined } : {}) };
    const hand = await merge('hand', row, room[name], sent);
    const rest = await merge('rest', row, room[name], sent);
    const invoke = await merge('invoke', row, room[name], sent);
    expect(rest).toEqual(hand);
    expect(invoke).toEqual(hand);
    // The service is asked the same on each door, with nothing the body added.
    if (hand.status === 200 || hand.status === 429) {
      expect(asked).toHaveLength(3);
      expect(asked[1]).toEqual(asked[0]);
      expect(asked[2]).toEqual(asked[0]);
      expect(asked[0]).not.toHaveProperty('extra');
    } else {
      expect(asked).toEqual([]);
    }
    if (row === 'owner') {
      expect(hand.status).toBe({ lands: 200, busy: 429, 'says nothing': 400 }[body]);
      // The wait the next caller would get in the room's merge queue, on a busy room alone.
      expect(hand.wait).toBe(
        body === 'busy'
          ? String(Math.ceil(readRoomRepoConfig().mergeQueueWaitMs / 1000))
          : undefined
      );
    }
    if (row === 'agent seat' && name === 'B' && body !== 'says nothing') {
      expect([hand.status, hand.body.code]).toEqual([404, 'room_not_found']);
    }
    // Who is calling comes before what they sent.
    if (row === 'unverified' || row === 'revoked agent') expect(hand.status).toBe(401);
  });

  it('refuses a network sign-in on both doors, and merges nothing', async () => {
    for (const door of ['rest', 'invoke'] as const) {
      const answer = await merge(door, 'network', room.A, BODIES.lands);
      expect([answer.status, answer.body.code]).toEqual([403, 'not_from_network']);
    }
    expect(asked).toEqual([]);
  });
});

it('starts no turn when a discussion opens, in a room whose agent answers everything', async () => {
  const before = getRoomService();
  const harness = createRoomHarness({
    agents: agentLookupFor({
      [ANA_PATH]: { name: 'ana', displayName: 'Ana', responseMode: 'always' },
    }),
    runner: scriptedRunner(() => 'on it'),
    ownerUserId: install.ownerId(),
  });
  const { service } = harness;
  setRoomService(service);
  install.serve(groups());
  try {
    const me = service.authorRegistry.bindOwner(install.ownerId()).id;
    const roomId = service.createRoom(
      { kind: 'channel', title: 'Backend', members: [], agentPaths: [ANA_PATH] },
      viewerOf(service, me)
    ).id;
    const open = (title: string) =>
      service.canvas.open(roomId, me, { type: 'json', data: {}, title }).id;

    // Both doors, and an agent as well as the person: each opens a new discussion.
    for (const row of ['owner', 'agent seat']) {
      const documentId = open(`the plan, ${row}`);
      const rest = await ask(row, `/api/rooms/${roomId}/canvas/${documentId}/thread`);
      expect(rest.status).toBe(201);
      const invoke = await ask(row, '/api/capabilities/rooms.discuss_canvas_document/invoke').send({
        roomId,
        documentId: open(`the budget, ${row}`),
      });
      expect(invoke.body.created).toBe(true);
    }
    await service.triggersIdle();
    expect(harness.runner.turns).toEqual([]);

    // The same room does start one for a message to its agent, so the silence above means something.
    service.post(roomId, viewerOf(service, me), { authorId: me, text: '@ana how is it going?' });
    await settleUntil(() => harness.runner.turns.length === 1, 'the agent answered a message');
  } finally {
    setRoomService(before);
    install.serve(groups());
  }
});
