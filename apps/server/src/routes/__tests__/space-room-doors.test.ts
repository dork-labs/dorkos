/**
 * @vitest-environment node
 *
 * The rooms of a space, asked on the routes as they were (`space-room-hand-routes.ts`), on the paths
 * that replaced them and by id (DOR-4978), for each kind of caller, behind the real `/api` chain on
 * an install with an owner. Only the space itself is stood in for: its connection, its adapter and
 * the worker that sends agents' messages.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { auditEvents } from '@dorkos/db';
import type { CommunityCursor } from '@dorkos/shared/community-adapter';
import { noopLogger } from '@dorkos/shared/logger';

import { createCapabilityAttributionObserver } from '../../services/core/agent-identity/capability-attribution.js';
import { readOwnerAccount } from '../../services/core/auth/index.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { configManager } from '../../services/core/config-manager.js';
import { ActivityService } from '../../services/record/activity/activity-service.js';
import { resetAuditTrail } from '../../services/record/audit/audit-trail.js';
import { wireAuditTrail } from '../../services/record/audit/wire-audit-trail.js';
import { spacesDomain } from '../../services/communities/doors/spaces-domain.js';
import { RemoteDmCommunityAdapter } from '../../services/communities/remote/adapter/remote-dm-adapter.js';
import { RemoteCommunityPairingService } from '../../services/communities/remote/pairing-service.js';
import { PinnedHttpError } from '../../services/communities/remote/pinned-origin.js';
import {
  setRemoteCommunityDb,
  setRemoteCommunityDeliveryProjection,
  setRemoteCommunityDeliveryRetry,
  setRemoteCommunityLifecycle,
} from '../../services/communities/remote/state.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { CALLER_KINDS, roomAuthorInstall, type CallerKind } from './room-author-harness.js';
import { SPACE_ROOM_IDS } from './mounted-ids/spaces.js';
import { aRoom, anEntry, connection, member, REF } from './space-room-fixtures.js';
import { handSpaceRoomRoutes } from './space-room-hand-routes.js';

const install = roomAuthorInstall(() => []);

const OWNER: CallerKind = 'person, login on';

const adapter = RemoteDmCommunityAdapter.prototype;
/** Everything that would reach the space, or this computer's own work for it. */
const reached = {
  status: vi.spyOn(RemoteCommunityPairingService.prototype, 'status'),
  connect: vi.spyOn(adapter, 'connect'),
  listRooms: vi.spyOn(adapter, 'listRooms'),
  getRoom: vi.spyOn(adapter, 'getRoom'),
  history: vi.spyOn(adapter, 'listEntriesWithThreadRoot'),
  postEntry: vi.spyOn(adapter, 'postEntry'),
  listMembers: vi.spyOn(adapter, 'listMembers'),
  joinRoom: vi.spyOn(adapter, 'joinRoom'),
  leaveRoom: vi.spyOn(adapter, 'leaveRoom'),
  getReadCursor: vi.spyOn(adapter, 'getReadCursor'),
  setReadCursor: vi.spyOn(adapter, 'setReadCursor'),
  retry: vi.fn(),
  haltRoom: vi.fn(),
  haltRoomAgent: vi.fn(),
};

beforeAll(() => {
  const { db, home } = install.stores();
  vi.stubEnv('DORK_HOME', home);
  setRemoteCommunityDb(db);
  setRemoteCommunityLifecycle({
    haltRoom: reached.haltRoom,
    haltRoomAgent: reached.haltRoomAgent,
  } as never);
  setRemoteCommunityDeliveryRetry(reached.retry);
  setRemoteCommunityDeliveryProjection({
    originForRemoteEntry: () => null,
    list: () => [
      {
        communityRef: REF,
        remoteRoomId: 'room-a',
        idempotencyKey: 'key-a',
        author: { kind: 'agent', displayName: 'Ana' },
        text: 'on it',
        parentEntryId: null,
        attachments: [],
        state: 'pending',
        retryable: true,
      },
    ],
  } as never);
  configManager.set('spaces', { ...configManager.get('spaces'), enabled: true });
});
afterAll(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

/** Put the space back as it was, and forget who asked it what. */
function settle(): void {
  for (const spy of Object.values(reached)) spy.mockReset();
  reached.status.mockResolvedValue(connection());
  reached.connect.mockResolvedValue({
    status: 'connected',
    identity: { community: REF, memberId: 'member-owner' },
  });
  reached.listRooms.mockImplementation(async () => [aRoom()]);
  reached.getRoom.mockImplementation(async () => aRoom());
  reached.history.mockImplementation(async () => ({
    entries: [anEntry()],
    nextCursor: 'cursor-next' as CommunityCursor,
  }));
  reached.postEntry.mockImplementation(async () => anEntry());
  reached.listMembers.mockResolvedValue([member]);
  reached.joinRoom.mockImplementation(async () => aRoom());
  reached.leaveRoom.mockImplementation(async () => aRoom());
  reached.getReadCursor.mockResolvedValue('cursor-a' as CommunityCursor);
  reached.setReadCursor.mockResolvedValue(undefined);
  reached.retry.mockResolvedValue('retried');
  reached.haltRoom.mockResolvedValue(2);
  reached.haltRoomAgent.mockResolvedValue(1);
}
beforeEach(settle);

type Side = 'hand' | 'doors';
/** Serve one side. */
function serve(side: Side): void {
  if (side === 'hand') {
    install.serve([{ path: '/api/communities', routes: handSpaceRoomRoutes() }]);
    return;
  }
  const activity = new ActivityService(install.stores().db);
  const registry = composeRegistry(
    [spacesDomain],
    { logger: noopLogger },
    createCapabilityAttributionObserver(activity)
  );
  const { capabilities } = spacesDomain;
  install.serve([
    { path: '/', routes: createCapabilityHttpRoutes({ registry: () => registry, capabilities }) },
    { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry) },
  ]);
  wireAuditTrail({ db: install.stores().db, activity, installId: 'inst-1', readOwnerAccount });
}

type Id = (typeof SPACE_ROOM_IDS)[number];
interface Ask {
  readonly name: string;
  readonly id: Id;
  readonly method: 'get' | 'post' | 'put' | 'delete';
  /** Below `/api/communities`. */
  readonly path: string;
  readonly body?: object;
  /** The same ask by id. */
  readonly input: object;
  readonly status: number;
  /** What differs in the space for this ask. */
  readonly given?: () => void;
}

const at = { ref: REF, roomId: 'room-a' };
const base = `/${REF}/rooms/room-a`;
const message = { text: 'hello', idempotencyKey: 'key-a' };
const LONG = 'k'.repeat(129);
const retry = (name: string, result: string, status: number): Ask => ({
  name: `retry a message ${name}`,
  id: 'spaces.retry_delivery',
  method: 'post',
  path: `${base}/deliveries/key-a/attempts`,
  input: { ...at, idempotencyKey: 'key-a' },
  status,
  given: () => reached.retry.mockResolvedValue(result),
});

/** One good ask per capability. */
const GOOD: readonly Ask[] = [
  {
    name: 'list the rooms',
    id: 'spaces.list_rooms',
    method: 'get',
    path: `/${REF}/rooms`,
    input: { ref: REF },
    status: 200,
  },
  { name: 'read a room', id: 'spaces.get_room', method: 'get', path: base, input: at, status: 200 },
  {
    name: 'read its history',
    id: 'spaces.list_entries',
    method: 'get',
    path: `${base}/entries`,
    input: at,
    status: 200,
  },
  {
    name: 'post',
    id: 'spaces.post_message',
    method: 'post',
    path: `${base}/entries`,
    body: message,
    input: { ...at, ...message },
    status: 201,
  },
  {
    name: 'list its members',
    id: 'spaces.list_room_members',
    method: 'get',
    path: `${base}/members`,
    input: at,
    status: 200,
  },
  {
    name: 'join',
    id: 'spaces.join_room',
    method: 'post',
    path: `${base}/membership`,
    input: at,
    status: 200,
  },
  {
    name: 'leave',
    id: 'spaces.leave_room',
    method: 'delete',
    path: `${base}/membership`,
    input: at,
    status: 204,
  },
  {
    name: 'read the read marker',
    id: 'spaces.get_read_cursor',
    method: 'get',
    path: `${base}/read-cursor`,
    input: at,
    status: 200,
  },
  {
    name: 'save the read marker',
    id: 'spaces.set_read_cursor',
    method: 'put',
    path: `${base}/read-cursor`,
    body: { cursor: 'cursor-b' },
    input: { ...at, cursor: 'cursor-b' },
    status: 200,
  },
  retry('that waits', 'retried', 200),
  {
    name: 'stop every agent',
    id: 'spaces.halt_room',
    method: 'post',
    path: `${base}/halt`,
    input: at,
    status: 200,
  },
  {
    name: 'stop one agent',
    id: 'spaces.halt_agent',
    method: 'post',
    path: `${base}/agents/agent-a/halt`,
    input: { ...at, localAgentId: 'agent-a' },
    status: 200,
  },
];
const good = (id: Id) => GOOD.find((ask) => ask.id === id)!;
/** A good ask with some of it changed. */
const but = (id: Id, name: string, change: Partial<Ask>): Ask => ({ ...good(id), name, ...change });
const history = (query: string, input: object, status: number): Ask =>
  but('spaces.list_entries', `read history with ?${query}`, {
    path: `${base}/entries?${query}`,
    input: { ...at, ...input },
    status,
  });
const noRoom = () => reached.getRoom.mockResolvedValue(null);

const OTHERS: readonly Ask[] = [
  retry('already sending', 'in-flight', 202),
  retry('already queued', 'queued', 202),
  retry('that is not waiting', 'missing', 404),
  retry('that cannot be sent again', 'terminal', 409),
  but('spaces.retry_delivery', 'retry with a key that is too long', {
    path: `${base}/deliveries/${LONG}/attempts`,
    input: { ...at, idempotencyKey: LONG },
    status: 400,
  }),
  but('spaces.retry_delivery', 'retry with a bad space', {
    path: '/no%2Fspace/rooms/room-a/deliveries/key-a/attempts',
    input: { ...at, ref: 'no/space', idempotencyKey: 'key-a' },
    status: 400,
  }),
  but('spaces.list_rooms', 'list the rooms of a bad space', {
    path: '/no%2Fspace/rooms',
    input: { ref: 'no/space' },
    status: 404,
  }),
  but('spaces.list_rooms', 'list the rooms when the sign-in ended', {
    status: 409,
    given: () => reached.connect.mockResolvedValue({ status: 'unauthorized' } as never),
  }),
  but('spaces.list_rooms', 'list the rooms of a space that is down', {
    status: 502,
    given: () => reached.connect.mockResolvedValue({ status: 'unavailable' } as never),
  }),
  but('spaces.get_room', 'read a room that is not there', { status: 404, given: noRoom }),
  but('spaces.get_read_cursor', 'read the marker of no room', { status: 404, given: noRoom }),
  but('spaces.set_read_cursor', 'save the marker of no room', { status: 404, given: noRoom }),
  but('spaces.set_read_cursor', 'save no marker', { body: {}, input: at, status: 400 }),
  but('spaces.set_read_cursor', 'save an empty marker', {
    body: { cursor: '' },
    input: { ...at, cursor: '' },
    status: 400,
  }),
  but('spaces.set_read_cursor', 'save a marker with an extra field', {
    body: { cursor: 'cursor-b', extra: 1 },
    input: { ...at, cursor: 'cursor-b', extra: 1 },
  }),
  history(
    'limit=5&cursor=c1&threadRootId=entry-a',
    { limit: 5, cursor: 'c1', threadRootId: 'entry-a' },
    200
  ),
  history('limit=0', { limit: 0 }, 400),
  history('limit=101', { limit: 101 }, 400),
  history('limit=1.5', { limit: 1.5 }, 400),
  history('limit=', { limit: '' }, 400),
  history('limit=5&limit=6', { limit: [5, 6] }, 400),
  history(
    'cursor=a&cursor=b&threadRootId=a&threadRootId=b',
    { cursor: ['a'], threadRootId: ['a'] },
    200
  ),
  but('spaces.post_message', 'post nothing', {
    body: { ...message, text: '' },
    input: { ...at, ...message, text: '' },
    status: 400,
  }),
  but('spaces.post_message', 'post as somebody else', {
    body: { ...message, actingMemberId: 'member-sam' },
    input: { ...at, ...message, actingMemberId: 'member-sam' },
    status: 400,
  }),
  but('spaces.post_message', 'post while the room is slow', {
    status: 429,
    given: () =>
      reached.postEntry.mockRejectedValue(new PinnedHttpError(429, 'COMMUNITY_SLOW_MODE', 12)),
  }),
  but('spaces.post_message', 'post to a space that answers 426', {
    status: 426,
    given: () => reached.postEntry.mockRejectedValue(new PinnedHttpError(426)),
  }),
  but('spaces.halt_room', 'stop agents when stopping fails', {
    status: 502,
    given: () => reached.haltRoom.mockRejectedValue(new Error('made-up failure')),
  }),
];

/** What a caller is told, and everything it reached. */
async function answer(req: ReturnType<typeof install.as>, ask: Ask, body: object | undefined) {
  settle();
  ask.given?.();
  const res = await (body === undefined ? req : req.send(body));
  return {
    status: res.status,
    type: res.headers['content-type'],
    retryAfter: res.headers['retry-after'],
    body: res.body,
    calls: Object.entries(reached).flatMap(([name, spy]) =>
      (spy.mock.calls as unknown[][]).map((args) => [name, ...args])
    ),
  };
}
function byPath(side: Side, ask: Ask, kind: CallerKind, headers: Record<string, string> = {}) {
  serve(side);
  const path = side === 'hand' ? ask.path.replace(/\/attempts$/, '/retry') : ask.path;
  return answer(
    install.as(kind, ask.method, `/api/communities${path}`).set(headers),
    ask,
    ask.body
  );
}
function byId(ask: Ask, kind: CallerKind) {
  serve('doors');
  return answer(install.as(kind, 'post', `/api/capabilities/${ask.id}/invoke`), ask, ask.input);
}

it('asks for every room capability', () => {
  expect(GOOD.map((ask) => ask.id)).toEqual([...SPACE_ROOM_IDS]);
});

describe.each([...GOOD, ...OTHERS])('$name', (ask) => {
  it('answers the owner as the hand route did, on its path and by id', async () => {
    const path = await byPath('doors', ask, OWNER);
    expect(path.status, JSON.stringify(path.body)).toBe(ask.status);
    expect(path).toEqual(await byPath('hand', ask, OWNER));
    const id = await byId(ask, OWNER);
    // By id, success is always 200 with a body.
    expect(id.status).toBe(ask.status < 300 ? 200 : ask.status);
    expect(id.calls).toEqual(path.calls);
    if (ask.status !== 204) expect(id.body).toEqual(path.body);
  });
});

describe.each(GOOD)('$name, by each kind of caller', (ask) => {
  it.each(CALLER_KINDS)('answers %s as the hand route did', async (kind) => {
    expect(await byPath('doors', ask, kind)).toEqual(await byPath('hand', ask, kind));
  });

  it.each(['verified agent', 'unverified token', 'program key'] as const)(
    'refuses %s on both doors, and reaches no space',
    async (kind) => {
      for (const told of [await byPath('doors', ask, kind), await byId(ask, kind)]) {
        expect([told.status, told.calls]).toEqual([403, []]);
      }
    }
  );

  it('answers a changed owner, a lost right and an ended sign-in as the hand route did', async () => {
    const changed = { 'x-dorkos-community-owner': 'somebody-else' };
    const told = await byPath('doors', ask, OWNER, changed);
    expect([told.status, told.calls]).toEqual([412, []]);
    expect(told).toEqual(await byPath('hand', ask, OWNER, changed));

    const none = { read: false, post: false, enrollAgent: false, stream: false };
    const lost = { state: 'verified' as const, effective: none, lastKnown: null };
    for (const over of [{ access: lost }, { status: 'reconnect-required' as const }]) {
      const given = () => reached.status.mockResolvedValue(connection(over as never));
      const asked = { ...ask, given };
      expect(await byPath('doors', asked, OWNER)).toEqual(await byPath('hand', asked, OWNER));
    }
  });
});

describe('with spaces off', () => {
  beforeAll(() => {
    configManager.set('spaces', { ...configManager.get('spaces'), enabled: false });
  });
  afterAll(() => {
    configManager.set('spaces', { ...configManager.get('spaces'), enabled: true });
  });

  it.each(GOOD)('answers the owner on neither door, and reaches no space: $name', async (ask) => {
    for (const told of [await byPath('doors', ask, OWNER), await byId(ask, OWNER)]) {
      expect([told.status, told.body.code, told.calls]).toEqual([404, 'spaces_disabled', []]);
    }
  });
});

describe('what the paths answer differently now', () => {
  it('tells a request wrong in two ways about its limit, where it heard about the space', async () => {
    const ask = but('spaces.list_entries', '', {
      path: '/no%2Fspace/rooms/room-a/entries?limit=0',
    });
    expect((await byPath('hand', ask, OWNER)).status).toBe(404);
    const told = await byPath('doors', ask, OWNER);
    expect([told.status, told.calls]).toEqual([400, []]);
  });

  it('posts to the room its path names, whatever room the body names', async () => {
    const body = { ...message, ref: 'remote_other', roomId: 'room-b' };
    const ask = but('spaces.post_message', '', { body });
    expect((await byPath('hand', ask, OWNER)).status).toBe(400);
    const told = await byPath('doors', ask, OWNER);
    const plain = await byPath('doors', good('spaces.post_message'), OWNER);
    expect([told.status, told.calls]).toEqual([201, plain.calls]);
  });
});

describe('what the audit log keeps', () => {
  // Rows are never deleted, so each case reads only what it added.
  let before = 0;
  const all = () =>
    install
      .stores()
      .db.select()
      .from(auditEvents)
      .all()
      .map((row) => `${row.action} ${row.targetId}`);
  const rows = () => all().slice(before);
  const WRITES = GOOD.filter((ask) => ask.method !== 'get');
  const QUIET: readonly Id[] = ['spaces.post_message', 'spaces.set_read_cursor'];
  beforeEach(() => {
    before = all().length;
  });
  afterAll(() => resetAuditTrail());

  it.each(WRITES)(
    'keeps a row for the owner’s own call only where it should: $name',
    async (ask) => {
      await byPath('doors', ask, OWNER);
      await byId(ask, OWNER);
      // A call that always leaves a row, so a missing one is not only late.
      await byPath('doors', good('spaces.halt_room'), OWNER);
      const last = 'capability.invoked spaces.halt_room';
      await vi.waitFor(() => expect(rows().at(-1)).toBe(last));
      // By id, a quiet call still leaves the request's own general row, as any post by id does.
      expect(rows().slice(0, -1)).toEqual(
        QUIET.includes(ask.id)
          ? [`http.post /api/capabilities/${ask.id}/invoke`]
          : Array(2).fill(`capability.invoked ${ask.id}`)
      );
    }
  );

  it.each(QUIET.map(good))('keeps a row when it fails: $name', async (ask) => {
    const given = () => reached.status.mockRejectedValue(new Error('made-up failure'));
    expect((await byPath('doors', { ...ask, given }, OWNER)).status).toBe(502);
    await vi.waitFor(() => expect(rows()).toEqual([`capability.failed ${ask.id}`]));
  });
});
