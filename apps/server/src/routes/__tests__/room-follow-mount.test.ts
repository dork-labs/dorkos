/**
 * Following somebody's browser in a room on the capability mount (DOR-4978) answers every caller
 * what the deleted hand routes did, on the REST path and on `/invoke`. {@link deletedFollowRoutes}
 * holds those routes as they were.
 *
 * @vitest-environment node
 */
import { Hono } from 'hono';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { readJsonBody } from '@dorkos/http-kit';
import {
  FollowRoomMemberRequestSchema,
  PublishRoomViewRequestSchema,
} from '@dorkos/shared/room-schemas';
import { noopLogger } from '@dorkos/shared/logger';
import type { ApiEnv } from '../../http/api-chain.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { readOwnerAccount } from '../../services/core/auth/index.js';
import { getRoomService, RoomError } from '../../services/rooms/index.js';
import { roomFollowCapabilities } from '../../services/rooms/follow/room-follow-capabilities.js';
import { viewerOf } from '../../services/rooms/__tests__/room-viewers.js';
import { installProgramReach } from '../../lib/program-reach/program-reach.js';
import { everyKeyReachesAll } from '../../lib/program-reach/__tests__/program-fixture.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { parseOrRefuse, roomRoute, type RoomCaller } from '../room-route.js';
import { ANA_PATH, roomAuthorInstall } from './room-author-harness.js';
import { doorsOf, ROWS, type Write } from './room-writes-hand-routes.js';

/** The three deleted hand routes, word for word (`git show 47b677d157:apps/server/src/routes/room-follow.ts`). */
function deletedFollowRoutes(): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>();
  const requirePersonCaller = (caller: RoomCaller): string => {
    const author = caller();
    if (author.kind !== 'human') {
      throw new RoomError('PEOPLE_ONLY', 'Only a person can follow somebody, or be followed.');
    }
    return author.id;
  };
  router.put('/:id/follow', (c) => {
    const body = parseOrRefuse(c, FollowRoomMemberRequestSchema, readJsonBody(c));
    if (body instanceof Response) return body;
    return roomRoute(c, 'PUT /:id/follow', (caller) => {
      getRoomService().follow.follow(c.req.param('id'), requirePersonCaller(caller), body.memberId);
      return c.body(null, 204);
    });
  });
  router.delete('/:id/follow', (c) =>
    roomRoute(c, 'DELETE /:id/follow', (caller) => {
      getRoomService().follow.unfollow(c.req.param('id'), requirePersonCaller(caller));
      return c.body(null, 204);
    })
  );
  router.post('/:id/follow/view', (c) => {
    const body = parseOrRefuse(c, PublishRoomViewRequestSchema, readJsonBody(c));
    if (body instanceof Response) return body;
    return roomRoute(c, 'POST /:id/follow/view', (caller) => {
      const followed = getRoomService().follow.publishView(
        c.req.param('id'),
        requirePersonCaller(caller),
        body
      );
      return c.json({ followed });
    });
  });
  return router;
}

// This file tests each door's own answer to a key, so its key reaches all chats.
beforeEach(() => everyKeyReachesAll());
afterEach(() => installProgramReach(null));

const install = roomAuthorInstall(() => {
  const registry = composeRegistry([{ name: 'rooms', capabilities: roomFollowCapabilities }], {
    logger: noopLogger,
    roomDeps: { rooms: getRoomService() } as never,
  });
  return [
    {
      path: '/',
      routes: createCapabilityHttpRoutes({
        registry: () => registry,
        capabilities: roomFollowCapabilities,
      }),
    },
    { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry) },
    { path: '/api/twin', routes: deletedFollowRoutes() },
  ];
});
const doors = doorsOf(install);
const DOORS = ['hand', 'rest', 'invoke'] as const;

/** The owner, Ana's seat and Sam, a person. */
let room = '';
/** A room there isn't, which reads the same as one the caller is not in. */
const NO_ROOM = 'no-such-room';
let owner = '';
let ana = '';
let sam = '';

beforeAll(() => {
  const service = getRoomService();
  owner = service.authorRegistry.bindOwner(readOwnerAccount()!.id).id;
  sam = install.externalAuthorId();
  room = service.createRoom(
    { kind: 'channel', title: 'Release train', members: [sam], agentPaths: [ANA_PATH] },
    viewerOf(service, owner)
  ).id;
  ana = service.authorRegistry.resolveAgent(ANA_PATH, 'Ana').id;
});
afterEach(() => {
  for (const person of [owner, sam]) getRoomService().follow.unfollow(room, person);
});

const follow = (roomId: string, body: object = { memberId: sam }): Write => ({
  id: 'rooms.follow',
  method: 'put',
  path: `/${roomId}/follow`,
  params: { roomId },
  body,
});
const unfollow = (roomId: string): Write => ({
  id: 'rooms.unfollow',
  method: 'delete',
  path: `/${roomId}/follow`,
  params: { roomId },
  body: {},
});
const share = (roomId: string, body: object = { documentId: 'doc-1', scrollY: 40 }): Write => ({
  id: 'rooms.share_view',
  method: 'post',
  path: `/${roomId}/follow/view`,
  params: { roomId },
  body,
});

describe.each([
  ['rooms.follow', follow, 204, 404],
  ['rooms.unfollow', unfollow, 204, 204],
  ['rooms.share_view', share, 200, 404],
] as const)('%s answers as its hand route did', (_id, write, done, unknownRoom) => {
  it.each(ROWS)('%s, in a room they are in', async (row) => {
    const hand = await doors.hand(row, write(room));
    expect(await doors.rest(row, write(room))).toEqual(hand);
    const invoke = await doors.invoke(row, write(room));
    // By id a success is always 200 with a body, so an empty 204 has nothing to compare there.
    expect(invoke.status).toBe(hand.status < 300 ? 200 : hand.status);
    if (hand.status !== 204) expect(invoke.body).toEqual(hand.body);
    // With an owner set up, only their session or their network sign-in is a person here.
    const person = row === 'owner' || row === 'network';
    expect(hand.status).toBe(person ? done : row === 'agent seat' ? 403 : 401);
  });

  it('refuses an agent before it reads the room', async () => {
    for (const door of DOORS) {
      const answer = await doors[door]('agent seat', write(NO_ROOM));
      expect([answer.status, answer.body.code]).toEqual([403, 'person_only']);
    }
  });

  it('answers a person for a room there isn’t', async () => {
    const hand = await doors.hand('owner', write(NO_ROOM));
    expect(hand.status).toBe(unknownRoom);
    expect(await doors.rest('owner', write(NO_ROOM))).toEqual(hand);
    const invoke = await doors.invoke('owner', write(NO_ROOM));
    expect(invoke.status).toBe(unknownRoom === 204 ? 200 : unknownRoom);
  });
});

it.each([
  ['rooms.follow', () => follow(room, { memberId: 7 })],
  ['rooms.share_view', () => share(room, { scrollY: 'far' })],
] as const)('%s answers a bad body 400 before it asks who is calling', async (_id, write) => {
  // An unverified token would be 401 if the caller were asked first.
  for (const door of DOORS) {
    const answer = await doors[door]('unverified', write());
    expect([answer.status, answer.body.code]).toEqual([400, 'invalid_request']);
  }
});

it.each([
  ['yourself', (): string => owner, 400],
  ['an agent', (): string => ana, 403],
  ['somebody not in the room', (): string => 'nobody-here', 404],
] as const)('refuses following %s', async (_who, memberId, status) => {
  const hand = await doors.hand('owner', follow(room, { memberId: memberId() }));
  expect(hand.status).toBe(status);
  expect(await doors.rest('owner', follow(room, { memberId: memberId() }))).toEqual(hand);
  expect(await doors.invoke('owner', follow(room, { memberId: memberId() }))).toEqual(hand);
});

describe.each(['rest', 'invoke'] as const)('through %s', (door) => {
  it('following claims the person named, and stopping drops it', async () => {
    const { follow: claims } = getRoomService();
    await doors[door]('owner', follow(room));
    expect(claims.followersOf(room, sam)).toEqual([owner]);
    await doors[door]('owner', unfollow(room));
    expect(claims.followersOf(room, sam)).toEqual([]);
  });

  it('a view says whether anybody is following', async () => {
    expect((await doors[door]('owner', share(room))).body).toEqual({ followed: false });
    getRoomService().follow.follow(room, sam, owner);
    expect((await doors[door]('owner', share(room))).body).toEqual({ followed: true });
  });
});
