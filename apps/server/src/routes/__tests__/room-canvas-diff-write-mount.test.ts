/**
 * Putting a reviewed file back on the capability mount (DOR-4978): `rooms.update_canvas_diff`
 * at `PUT /api/rooms/{id}/canvas/documents/{documentId}/diff` answers every caller what its
 * deleted hand route did (`PUT /api/rooms/{id}/canvas/{documentId}/diff`), on the REST path and
 * on `/invoke`, behind the room routes' own caller.
 *
 * The hand route is rebuilt here word for word on `roomRoute`
 * (`git show 93bd0800e5:apps/server/src/routes/room-canvas.ts`). Each row asserts status, code,
 * sentence and body on all three doors. Security's conditions for a room write:
 *
 * - A non-member gets the hand route's `404 room_not_found` on both doors, before any `403`.
 * - A network sign-in is refused, as the central network list refused the hand route's path
 *   (`file-writes`): it changes a file on this computer. The twin below is not on that list,
 *   so the network row is checked on its own.
 * - Each call leaves an audit row naming the actor, the room and the document, refused too.
 *
 * @vitest-environment node
 */
import { createHash } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { noopLogger } from '@dorkos/shared/logger';
import { readJsonBody } from '@dorkos/http-kit';
import { RoomCanvasDiffWriteRequestSchema } from '@dorkos/shared/room-files';
import type { Test } from '@dorkos/test-utils/supertest';
import { createTestDb } from '@dorkos/test-utils/db';
import { composeRegistry, type CapabilityDomain } from '../../services/core/capabilities/index.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import {
  getRoomFilesService,
  getRoomService,
  RoomError,
  tryGetRoomRepoService,
} from '../../services/rooms/index.js';
import {
  REVIEWING_IS_A_PERSONS,
  writeCanvasDiffReview,
} from '../../services/rooms/canvas/canvas-diff-review.js';
import { canvasDiffReviewDeps } from '../../services/rooms/canvas/read-room-canvas.js';
import { roomCanvasDiffWriteDoor } from '../../services/rooms/doors/room-canvas-diff-write-door.js';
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
import { parseOrRefuse, roomRoute } from '../room-route.js';
import { ANA_PATH, roomAuthorInstall, type CallerKind } from './room-author-harness.js';
import { installProgramReach } from '../../lib/program-reach/program-reach.js';
import { everyKeyReachesAll } from '../../lib/program-reach/__tests__/program-fixture.js';

// Spec right, setup changes (§8.7): this file tests each door's own answer to a key, so its key reaches all chats.
beforeEach(() => everyKeyReachesAll());
afterEach(() => installProgramReach(null));

/** The deleted hand route, as it was. */
function deletedHandRoute(): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>();
  router.put('/:id/canvas/:documentId/diff', (c) => {
    const body = parseOrRefuse(c, RoomCanvasDiffWriteRequestSchema, readJsonBody(c));
    if (body instanceof Response) return body;
    return roomRoute(c, 'PUT /:id/canvas/:documentId/diff', async (caller) => {
      const callerId = caller().id;
      const room = getRoomService().requireMembership(c.req.param('id'), caller.viewer());
      if (room.archived) throw new RoomError('ROOM_ARCHIVED', 'This room is archived');
      getRoomService().requirePersonAuthor(callerId, REVIEWING_IS_A_PERSONS);
      const deps = canvasDiffReviewDeps({
        rooms: getRoomService(),
        files: getRoomFilesService,
        worktreesPath: (id) => tryGetRoomRepoService()?.worktreesPathFor(id) ?? null,
      });
      return c.json(
        await writeCanvasDiffReview(deps, c.req.param('id'), c.req.param('documentId'), body)
      );
    });
  });
  return router;
}

function groups() {
  const domains: CapabilityDomain[] = [{ name: 'rooms', capabilities: [roomCanvasDiffWriteDoor] }];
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
    { path: '/api/twin', routes: deletedHandRoute() },
  ];
}
const install = roomAuthorInstall(groups);

/** Room A: the owner and Ana's seat. Room B: the owner only. Room C: Ana's too, archived. */
let roomA = '';
let roomB = '';
let roomC = '';
/** A document on each room's canvas that is not a review, so a person meets the review's 400. */
const notADiff: Record<string, string> = {};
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
  const create = (title: string, agentPaths: string[]) => {
    const id = service.createRoom(
      { kind: 'channel', title, members: [], agentPaths },
      viewerOf(service, owner)
    ).id;
    notADiff[id] = service.canvas.open(id, owner, { type: 'json', data: {} } as never).id;
    return id;
  };
  roomA = create('Release train', [ANA_PATH]);
  roomB = create('Owner notes', []);
  roomC = create('Last quarter', [ANA_PATH]);
  service.updateRoom(roomC, viewerOf(service, owner), { archived: true });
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

function ask(row: (typeof ROWS)[number], method: 'put' | 'post', url: string): Test {
  return row === 'revoked agent'
    ? install.asRevokedAgent(method, url)
    : install.as(KIND[row], method, url);
}

/** What a door answered, in full: status, code, sentence and body. */
async function answerOf(req: Test, body: object) {
  const res = await req.send(body);
  return { status: res.status, code: res.body?.code, detail: res.body?.detail, body: res.body };
}

const GOOD = { content: 'a line only the file holds\n', expectedHash: 'a-made-up-hash' };

/** The same request through the hand route, the REST path and `/invoke`. */
async function threeDoors(
  row: (typeof ROWS)[number],
  roomId: string,
  documentId: string,
  body: object = GOOD
) {
  const path = `${roomId}/canvas/${documentId}/diff`;
  return {
    hand: await answerOf(ask(row, 'put', `/api/twin/${path}`), body),
    rest: await answerOf(
      ask(row, 'put', `/api/rooms/${roomId}/canvas/documents/${documentId}/diff`),
      body
    ),
    invoke: await answerOf(ask(row, 'post', '/api/capabilities/rooms.update_canvas_diff/invoke'), {
      roomId,
      documentId,
      ...body,
    }),
  };
}

describe('rooms.update_canvas_diff answers as its hand route did', () => {
  it.each(
    ROWS.filter((row) => row !== 'network').flatMap((row) =>
      ['A', 'B', 'C'].flatMap((room) => [
        [row, room, 'no-such-doc'] as const,
        [row, room, 'not-a-diff'] as const,
      ])
    )
  )('%s on room %s, %s', async (row, room, doc) => {
    const roomId = { A: roomA, B: roomB, C: roomC }[room]!;
    const documentId = doc === 'no-such-doc' ? doc : notADiff[roomId]!;
    const doors = await threeDoors(row, roomId, documentId);
    expect(doors.rest).toEqual(doors.hand);
    expect(doors.invoke).toEqual(doors.hand);
    if (row === 'agent seat') {
      // Room first: Ana is not on room B's roster; room C is archived before anyone is asked.
      expect([doors.hand.status, doors.hand.code]).toEqual(
        { A: [403, 'person_only'], B: [404, 'room_not_found'], C: [409, 'room_archived'] }[room]
      );
    }
    if (row === 'owner' && room === 'A') {
      expect(doors.hand.status).toBe(doc === 'no-such-doc' ? 404 : 400);
    }
    if (row === 'unverified' || row === 'revoked agent') expect(doors.hand.status).toBe(401);
  });

  it.each(['A', 'B', 'C'])('refuses a network sign-in on both doors, room %s', async (room) => {
    const roomId = { A: roomA, B: roomB, C: roomC }[room]!;
    const doors = await threeDoors('network', roomId, notADiff[roomId]!);
    for (const door of [doors.rest, doors.invoke]) {
      expect([door.status, door.code]).toEqual([403, 'not_from_network']);
    }
    // REST meets the central list, as the old path did, in its own sentence.
    expect(doors.rest.detail).toBe('Files can be changed only at this computer.');
  });

  it.each(ROWS.filter((row) => row !== 'network'))(
    'checks the body first, as the hand route did: %s',
    async (row) => {
      // A body wrong both ways keeps the hand route's 400, even for a token that does not verify.
      const doors = await threeDoors(row, roomB, 'no-such-doc', { content: 'x', expectedHash: '' });
      expect(doors.hand.status).toBe(400);
      expect(doors.rest).toEqual(doors.hand);
      expect(doors.invoke.status).toBe(400);
    }
  );
});

// Security on #6210: with login off and an owner present, a real API key is a program, not the
// person, so it never puts a reviewed file back, on either door.
it('refuses a real API key with login off, on both doors', async () => {
  const documentId = notADiff[roomA]!;
  const rest = await install
    .asProgramKeyLoginOff('put', `/api/rooms/${roomA}/canvas/documents/${documentId}/diff`)
    .send(GOOD);
  const invoke = await install
    .asProgramKeyLoginOff('post', '/api/capabilities/rooms.update_canvas_diff/invoke')
    .send({ roomId: roomA, documentId, ...GOOD });
  // The room caller asks a program for the person's session before anything else.
  for (const res of [rest, invoke]) {
    expect([res.status, res.body.code]).toEqual([401, 'person_session_required']);
  }
});

describe('the audit rows', () => {
  // Ana is not in the test mesh, so the log names her by her folder's digest.
  const ANA_ACCOUNT = `unregistered:${createHash('sha256').update(ANA_PATH, 'utf8').digest('hex').slice(0, 16)}`;
  const action = 'rooms.canvas_diff_written';

  it('records the actor, the room and the document, allowed or refused', async () => {
    const before = audit.query({ action, limit: 200 }, { kind: 'owner' }).events.length;
    const rest = (roomId: string, documentId: string) =>
      `/api/rooms/${roomId}/canvas/documents/${documentId}/diff`;
    await answerOf(ask('owner', 'put', rest(roomA, notADiff[roomA]!)), GOOD);
    await answerOf(ask('agent seat', 'put', rest(roomB, 'no-such-doc')), GOOD);
    const events = audit.query({ action, limit: 200 }, { kind: 'owner' }).events;
    expect(events.length - before).toBe(2);
    const [stranger, owner] = events.slice(0, 2);
    expect(stranger).toMatchObject({
      outcome: 'refused',
      error: 'ROOM_NOT_FOUND',
      target: { type: 'room-canvas-document', id: 'no-such-doc', containerId: roomB },
    });
    expect(stranger!.actor).toMatchObject({ kind: 'agent', accountId: ANA_ACCOUNT });
    // The owner got past every gate and met the review's own refusal: not a review.
    expect(owner).toMatchObject({
      outcome: 'refused',
      error: 'CANVAS_ACTION_NOT_AVAILABLE_IN_A_ROOM',
      target: { type: 'room-canvas-document', id: notADiff[roomA], containerId: roomA },
    });
    expect(owner!.actor).toMatchObject({ kind: 'person', accountId: readOwnerAccount()!.id });
    // Never the file's content.
    expect(JSON.stringify(events.slice(0, 2))).not.toContain('a line only the file holds');
  });
});
