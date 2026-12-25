/**
 * A person's room controls on the capability mount (DOR-4978): removing a member, the room-wide
 * and one-agent stops and promoting a waiting message answer every caller what their deleted hand
 * routes did, on the REST path and on `/invoke`, behind the room routes' own caller.
 *
 * The hand routes are rebuilt here word for word on `roomRoute` (`git show 845804af1a:apps/server/src/routes/rooms.ts`).
 * Each row asserts status, code, sentence and body on all three doors. Security's conditions:
 *
 * - A non-member gets the hand routes' `404 room_not_found` (it can't tell the room exists), on
 *   both doors, before any `403`; nothing says `not_from_network` first.
 * - A network sign-in reaches them as the hand routes let it (`handler-rules`, no rule).
 * - Each call leaves an audit row naming the actor, the room and the target author, refused too.
 *
 * @vitest-environment node
 */
import { createHash } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { noopLogger } from '@dorkos/shared/logger';
import type { Test } from '@dorkos/test-utils/supertest';
import { createTestDb } from '@dorkos/test-utils/db';
import { composeRegistry, type CapabilityDomain } from '../../services/core/capabilities/index.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { getRoomService } from '../../services/rooms/index.js';
import { roomControlCapabilities } from '../../services/rooms/manage/room-control-capabilities.js';
import { readOwnerAccount } from '../../services/core/auth/index.js';
import { AuditLog } from '../../services/record/audit/audit-log.js';
import { AccountIds } from '../../services/record/audit/account-ids.js';
import {
  initAuditTrail,
  recordAudit,
  resetAuditTrail,
} from '../../services/record/audit/audit-trail.js';
import { viewerOf } from '../../services/rooms/__tests__/room-viewers.js';
import type { ApiEnv } from '../../http/api-chain.js';
import { roomRoute } from '../room-route.js';
import { ANA_PATH, roomAuthorInstall, type CallerKind } from './room-author-harness.js';
import { installProgramReach } from '../../lib/program-reach/program-reach.js';
import { everyKeyReachesAll } from '../../lib/program-reach/__tests__/program-fixture.js';

// Spec right, setup changes (§8.7): this file tests each door's own answer to a key, so its key reaches all chats.
beforeEach(() => everyKeyReachesAll());
afterEach(() => installProgramReach(null));

/** The four deleted hand routes, as they were. */
function deletedHandRoutes(): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>();
  router.delete('/:id/members/:authorId', (c) =>
    roomRoute(c, 'DELETE /:id/members/:authorId', (caller) => {
      getRoomService().removeMember(c.req.param('id'), caller.viewer(), c.req.param('authorId'));
      return c.body(null, 204);
    })
  );
  router.post('/:id/halt', (c) =>
    roomRoute(c, 'POST /:id/halt', async (caller) => {
      const stopped = await getRoomService().haltRoom(c.req.param('id'), caller.viewer());
      return c.json({ stopped });
    })
  );
  router.post('/:id/halt/:authorId', (c) =>
    roomRoute(c, 'POST /:id/halt/:authorId', async (caller) => {
      const stopped = await getRoomService().haltAgent(
        c.req.param('id'),
        c.req.param('authorId'),
        caller.viewer()
      );
      return c.json({ stopped });
    })
  );
  router.post('/:id/holds/:authorId/promote', (c) =>
    roomRoute(c, 'POST /:id/holds/:authorId/promote', (caller) => {
      const promoted = getRoomService().promoteHold(
        c.req.param('id'),
        c.req.param('authorId'),
        caller.viewer()
      );
      return c.json({ promoted });
    })
  );
  return router;
}

function groups() {
  const domains: CapabilityDomain[] = [{ name: 'rooms', capabilities: roomControlCapabilities }];
  const registry = composeRegistry(domains, {
    logger: noopLogger,
    roomDeps: { rooms: getRoomService() } as never,
    roomControlAudit: recordAudit,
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

/** Room A: the owner and Ana's seat. Room B: the owner only, so Ana is not a member. */
let roomA = '';
let roomB = '';
let anaAuthor = '';
let audit: AuditLog;

beforeAll(() => {
  const db = createTestDb();
  audit = new AuditLog(db);
  initAuditTrail({
    log: audit,
    accounts: new AccountIds({ db, installId: 'test', readOwnerAccount: () => null }),
  });
  const service = getRoomService();
  const owner = service.authorRegistry.bindOwner(readOwnerAccount()!.id).id;
  roomA = service.createRoom(
    { kind: 'channel', title: 'Release train', members: [], agentPaths: [ANA_PATH] },
    viewerOf(service, owner)
  ).id;
  roomB = service.createRoom(
    { kind: 'channel', title: 'Owner notes', members: [], agentPaths: [] },
    viewerOf(service, owner)
  ).id;
  anaAuthor = service.authorRegistry.resolveAgent(ANA_PATH, 'Ana').id;
});

afterAll(() => resetAuditTrail());

/** Who asks, as the rows name them. */
type Row = 'owner' | 'person, login off' | 'agent seat' | 'program key' | 'network' | 'unverified';
const KIND: Record<Row, CallerKind> = {
  owner: 'person, login on',
  'person, login off': 'person, login off',
  'agent seat': 'verified agent',
  'program key': 'program key',
  network: 'network',
  unverified: 'unverified token',
};
const ROWS = [
  'owner',
  'person, login off',
  'agent seat',
  'program key',
  'network',
  'unverified',
  'revoked agent',
] as const;

type Method = 'post' | 'delete';
function ask(row: (typeof ROWS)[number], method: Method, url: string): Test {
  return row === 'revoked agent'
    ? install.asRevokedAgent(method, url)
    : install.as(KIND[row], method, url);
}

/** What a door answered, in full: status, code, sentence and body. */
async function answerOf(req: Test, body?: object) {
  const res = await (body ? req.send(body) : req);
  return { status: res.status, code: res.body?.code, detail: res.body?.detail, body: res.body };
}

/** One control: its method, its path under a room, and its capability's input. */
interface Control {
  readonly id: string;
  readonly method: Method;
  readonly path: (room: string) => string;
  readonly input: (room: string) => object;
}
const CONTROLS: readonly Control[] = [
  {
    // Nobody is removed (no such member): each row is the caller's answer and the room's.
    id: 'rooms.remove_member',
    method: 'delete',
    path: (room) => `${room}/members/nobody-here`,
    input: (room) => ({ roomId: room, authorId: 'nobody-here' }),
  },
  {
    id: 'rooms.halt',
    method: 'post',
    path: (room) => `${room}/halt`,
    input: (room) => ({ roomId: room }),
  },
  {
    id: 'rooms.halt_agent',
    method: 'post',
    path: (room) => `${room}/halt/${anaAuthor}`,
    input: (room) => ({ roomId: room, authorId: anaAuthor }),
  },
  {
    id: 'rooms.promote_hold',
    method: 'post',
    path: (room) => `${room}/holds/${anaAuthor}/promote`,
    input: (room) => ({ roomId: room, authorId: anaAuthor }),
  },
];

/** The same request through the hand route, the REST path and `/invoke`. */
async function threeDoors(row: (typeof ROWS)[number], control: Control, room: string) {
  return {
    hand: await answerOf(ask(row, control.method, `/api/twin/${control.path(room)}`)),
    rest: await answerOf(ask(row, control.method, `/api/rooms/${control.path(room)}`)),
    invoke: await answerOf(
      ask(row, 'post', `/api/capabilities/${control.id}/invoke`),
      control.input(room)
    ),
  };
}

describe.each(CONTROLS.map((control) => [control.id, control] as const))(
  '%s answers as its hand route did',
  (_id, control) => {
    it.each(ROWS)('%s, in a room they are in', async (row) => {
      const doors = await threeDoors(row, control, roomA);
      expect(doors.rest).toEqual(doors.hand);
      expect(doors.invoke).toEqual(doors.hand);
      // The network passes as the hand route let it: the mount says nothing first.
      if (row === 'network') expect(doors.rest.code).not.toBe('not_from_network');
      // Only a person halts, promotes or removes: the room says so, after the room check.
      if (row === 'agent seat') expect(doors.hand.status).toBe(403);
      if (row === 'unverified' || row === 'revoked agent') expect(doors.hand.status).toBe(401);
    });

    it('answers a non-member 404 room_not_found on both doors, before any 403', async () => {
      // Ana is an agent, so a 403 would follow if the room check ran second.
      const doors = await threeDoors('agent seat', control, roomB);
      for (const door of [doors.hand, doors.rest, doors.invoke]) {
        expect([door.status, door.code]).toEqual([404, 'room_not_found']);
      }
      expect(doors.rest).toEqual(doors.hand);
      expect(doors.invoke).toEqual(doors.hand);
    });
  }
);

describe('the audit rows', () => {
  // Ana is not in the test mesh, so the log names her by her folder's digest.
  const ANA_ACCOUNT = `unregistered:${createHash('sha256').update(ANA_PATH, 'utf8').digest('hex').slice(0, 16)}`;
  const ACTIONS: Readonly<Record<string, string>> = {
    'rooms.remove_member': 'rooms.member_removed',
    'rooms.halt': 'rooms.halted',
    'rooms.halt_agent': 'rooms.agent_halted',
    'rooms.promote_hold': 'rooms.hold_promoted',
  };

  it.each(CONTROLS.map((control) => [control.id, control] as const))(
    '%s records the actor, the room and the target, allowed or refused',
    async (id, control) => {
      const action = ACTIONS[id]!;
      const before = audit.query({ action, limit: 200 }, { kind: 'owner' }).events.length;
      await answerOf(ask('owner', control.method, `/api/rooms/${control.path(roomA)}`));
      await answerOf(ask('agent seat', control.method, `/api/rooms/${control.path(roomB)}`));
      const events = audit.query({ action, limit: 200 }, { kind: 'owner' }).events;
      expect(events.length - before).toBe(2);
      const [refused, allowed] = events.slice(0, 2);
      const target =
        id === 'rooms.halt'
          ? { type: 'room', id: roomB }
          : { type: 'room-member', containerId: roomB };
      expect(refused).toMatchObject({ outcome: 'refused', error: 'ROOM_NOT_FOUND', target });
      // Ana's seat is the one refused, by her own account id; the owner's call names the owner.
      expect(refused!.actor).toMatchObject({ kind: 'agent', accountId: ANA_ACCOUNT });
      // The owner's halt and promote went through; removing nobody is the room's refusal.
      expect(allowed!.outcome).toBe(id === 'rooms.remove_member' ? 'refused' : 'ok');
      const member = id === 'rooms.remove_member' ? 'nobody-here' : anaAuthor;
      expect(allowed!.target).toEqual(
        id === 'rooms.halt'
          ? { type: 'room', id: roomA }
          : { type: 'room-member', id: member, containerId: roomA }
      );
      expect(allowed!.actor).toMatchObject({ kind: 'person', accountId: readOwnerAccount()!.id });
    }
  );
});
