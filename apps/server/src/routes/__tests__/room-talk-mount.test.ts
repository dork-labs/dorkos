/**
 * Posting, replying and reacting on the capability mount (DOR-4978) answer every caller what their
 * deleted hand routes did, on the REST path and on `/invoke`; every turn a post starts keeps the
 * caller's own bound; and a row about one never holds the room, the member or the words.
 *
 * @vitest-environment node
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from 'vitest';
import { auditEvents } from '@dorkos/db';
import { noopLogger } from '@dorkos/shared/logger';
import { createCapabilityAttributionObserver } from '../../services/core/agent-identity/capability-attribution.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { readOwnerAccount } from '../../services/core/auth/index.js';
import { getRoomService, type RoomService } from '../../services/rooms/index.js';
import { roomMembershipCapabilities } from '../../services/rooms/manage/room-membership-capabilities.js';
import { roomTalkCapabilities } from '../../services/rooms/manage/room-talk-capabilities.js';
import { viewerOf } from '../../services/rooms/__tests__/room-viewers.js';
import { ActivityService } from '../../services/record/activity/activity-service.js';
import { resetAuditTrail } from '../../services/record/audit/audit-trail.js';
import { wireAuditTrail } from '../../services/record/audit/wire-audit-trail.js';
import { installProgramReach } from '../../lib/program-reach/program-reach.js';
import { everyKeyReachesAll } from '../../lib/program-reach/__tests__/program-fixture.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { ANA_PATH, roomAuthorInstall } from './room-author-harness.js';
import { deletedRoomWrites, doorsOf, ROWS, type Write } from './room-writes-hand-routes.js';

// This file tests each door's own answer to a key, so its key reaches all chats.
beforeEach(() => everyKeyReachesAll());
afterEach(() => installProgramReach(null));

const CAPABILITIES = [...roomMembershipCapabilities, ...roomTalkCapabilities];
let feed: ActivityService | undefined;
const activity = () => (feed ??= new ActivityService(install.stores().db));
const install = roomAuthorInstall(() => {
  const registry = composeRegistry(
    [{ name: 'rooms', capabilities: CAPABILITIES }],
    { logger: noopLogger, roomDeps: { rooms: getRoomService() } as never },
    createCapabilityAttributionObserver(activity())
  );
  return [
    {
      path: '/',
      routes: createCapabilityHttpRoutes({ registry: () => registry, capabilities: CAPABILITIES }),
    },
    { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry) },
    { path: '/api/twin', routes: deletedRoomWrites() },
  ];
});
const doors = doorsOf(install);

const WORDS = 'the harbor crane is painted teal';
/** Room A and the Direct chat: the owner and Ana, who stays quiet. Room B: the owner only. */
let roomA = '';
let roomB = '';
let direct = '';
let ana = '';
/** The first message in each room. */
const root: Record<string, string> = {};

beforeAll(() => {
  wireAuditTrail({
    db: install.stores().db,
    activity: activity(),
    installId: 'inst-1',
    readOwnerAccount: () => null,
  });
  const service = getRoomService();
  const owner = service.authorRegistry.bindOwner(readOwnerAccount()!.id).id;
  const viewer = viewerOf(service, owner);
  ana = service.authorRegistry.resolveAgent(ANA_PATH, 'Ana').id;
  const open = (kind: 'channel' | 'dm', title: string, withAna: boolean) => {
    const { id } = service.createRoom(
      {
        kind,
        ...(kind === 'channel' ? { title } : {}),
        members: [],
        agentPaths: withAna ? [ANA_PATH] : [],
      },
      viewer
    );
    if (withAna) service.updateMembership(id, viewer, ana, 'silent');
    root[id] = service.post(id, viewer, { authorId: owner, text: 'The first message' }).id;
    return id;
  };
  roomA = open('channel', 'Release train', true);
  roomB = open('channel', 'Owner notes', false);
  direct = open('dm', '', true);
});
afterAll(() => resetAuditTrail());

const post = (roomId: string, body: object = { text: WORDS }): Write => ({
  id: 'rooms.post_message',
  method: 'post',
  path: `/${roomId}/entries`,
  params: { roomId },
  body,
});
const reply = (
  roomId: string,
  body: object = { rootEntryId: root[roomId], text: WORDS }
): Write => ({
  id: 'rooms.reply_in_thread',
  method: 'post',
  path: `/${roomId}/threads`,
  params: { roomId },
  body,
});
const react = (roomId: string, body: object = { emoji: '🎉', on: true }): Write => ({
  id: 'rooms.toggle_reaction',
  method: 'post',
  path: `/${roomId}/entries/${root[roomId]}/reactions`,
  params: { roomId, entryId: root[roomId] },
  body,
});
const TALK: ReadonlyArray<readonly [string, (roomId: string, body?: object) => Write]> = [
  ['rooms.post_message', post],
  ['rooms.reply_in_thread', reply],
  ['rooms.toggle_reaction', react],
];

describe.each(TALK)('%s answers as its hand route did', (_id, write) => {
  it.each(ROWS)('%s, in a room they are in', async (row) => {
    // The first call may be the one that adds a reaction, so both doors follow it.
    const hand = await doors.hand(row, write(roomA));
    expect(await doors.rest(row, write(roomA))).toEqual(hand);
    const invoke = await doors.invoke(row, write(roomA));
    expect(invoke.body).toEqual(hand.body);
    expect(invoke.status).toBe(hand.status < 300 ? 200 : hand.status);
    if (row === 'owner' || row === 'agent seat' || row === 'network') {
      expect(hand.status).toBe(202);
    }
    if (row === 'unverified' || row === 'revoked agent') expect(hand.status).toBe(401);
  });

  it('answers a non-member 404, on both doors', async () => {
    const hand = await doors.hand('agent seat', write(roomB));
    expect(hand.status).toBe(404);
    expect(await doors.rest('agent seat', write(roomB))).toEqual(hand);
    expect(await doors.invoke('agent seat', write(roomB))).toEqual(hand);
  });

  it('answers a bad body 400 before it asks who is calling', async () => {
    for (const door of [doors.hand, doors.rest, doors.invoke]) {
      const answer = await door('unverified', write(roomA, { text: 7, emoji: 7 }));
      expect([answer.status, answer.body.code]).toEqual([400, 'invalid_request']);
    }
  });
});

describe('who a message is from, and what its turns may do', () => {
  let posted: MockInstance<RoomService['post']>;
  beforeEach(() => {
    posted = vi.spyOn(getRoomService(), 'post');
  });
  afterEach(() => posted.mockRestore());
  /** The bound the last post was written with. */
  const bound = () => posted.mock.calls.at(-1)![4];

  it('is the caller the server resolved, whatever the body says', async () => {
    await doors.rest('agent seat', post(roomA, { text: WORDS, authorId: 'the-owner' }));
    expect(posted.mock.calls.at(-1)![2].authorId).toBe(ana);
  });

  it('holds a post from the network on the REST path', async () => {
    expect((await doors.rest('network', post(roomA))).status).toBe(202);
    expect(bound()).toBe('runtime-default');
  });
  it('holds a post from the network on /invoke', async () => {
    expect((await doors.invoke('network', post(roomA))).status).toBe(200);
    expect(bound()).toBe('runtime-default');
  });
  it('holds a reply from the network on the REST path', async () => {
    expect((await doors.rest('network', reply(roomA))).status).toBe(202);
    expect(bound()).toBe('runtime-default');
  });
  it('holds a reply from the network on /invoke', async () => {
    expect((await doors.invoke('network', reply(roomA))).status).toBe(200);
    expect(bound()).toBe('runtime-default');
  });

  it('holds nothing the owner says at this computer, in a channel or a direct message', async () => {
    for (const door of [doors.rest, doors.invoke]) {
      for (const write of [post(roomA), reply(roomA), post(direct), reply(direct)]) {
        expect((await door('owner', write)).status).toBeLessThan(300);
        expect(bound()).toBeUndefined();
      }
    }
  });

  it('posts nothing for a caller with no sign-in once an owner exists', async () => {
    for (const door of [doors.rest, doors.invoke]) {
      const answer = await door('person, login off', post(direct));
      expect([answer.status, answer.body.code]).toEqual([401, 'person_session_required']);
    }
    expect(posted).not.toHaveBeenCalled();
  });
});

describe('a handle from the network', () => {
  const rename = (): Write => ({
    id: 'rooms.rename_author',
    method: 'patch',
    path: `/authors/${ana}/handle`,
    params: { authorId: ana },
    body: { handle: 'ana-from-afar' },
  });
  const refused = async (door: typeof doors.rest) => {
    const answer = await door('network', rename());
    expect([answer.status, answer.body.code]).toEqual([403, 'not_from_network']);
    expect(answer).toEqual(await doors.hand('network', rename()));
    expect(getRoomService().authorRegistry.getById(ana)?.handle).not.toBe('ana-from-afar');
  };

  it('refuses renaming an agent from the network in the clear on the REST path', () =>
    refused(doors.rest));
  it('refuses renaming an agent from the network in the clear on /invoke', () =>
    refused(doors.invoke));
});

describe('the audit rows', () => {
  const rows = () => install.stores().db.select().from(auditEvents).all();
  /** The rows one call left, once a later recorded call has landed too. */
  async function left(call: () => Promise<unknown>) {
    const before = rows().length;
    await call();
    await doors.rest('agent seat', react(roomB));
    const since = () => rows().slice(before);
    await vi.waitFor(() =>
      expect(since().some((row) => row.action === 'capability.failed')).toBe(true)
    );
    return since().filter((row) => row.action !== 'capability.failed');
  }

  it.each(TALK)('%s leaves none for the owner', async (_id, write) => {
    expect(await left(() => doors.rest('owner', write(roomA)))).toEqual([]);
  });

  /** Nothing a row may hold: the room, a message, a member, the words or the emoji. */
  const holdsNothingSaid = (found: object[]) => {
    const text = JSON.stringify(found);
    for (const kept of [roomA, root[roomA]!, ana, WORDS, '🎉', 'Release train']) {
      expect(text).not.toContain(kept);
    }
  };

  it.each(TALK)('%s leaves one naming the agent that made it', async (id, write) => {
    const found = await left(() => doors.rest('agent seat', write(roomA)));
    expect(found.map((row) => [row.action, row.targetId, row.actorKind])).toEqual([
      ['capability.invoked', id, 'agent'],
    ]);
    holdsNothingSaid(found);
  });
});
