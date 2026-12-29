/**
 * Changing a room's canvas on the capability mount (DOR-4978) answers every caller what the
 * deleted hand routes did, on the REST path and on `/invoke`, and leaves the same canvas behind.
 * {@link deletedCanvasRoutes} holds those routes as they were.
 *
 * @vitest-environment node
 */
import { Hono, type Context } from 'hono';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { readJsonBody } from '@dorkos/http-kit';
import {
  CanvasEditingRequestSchema,
  CanvasViewingRequestSchema,
  OpenCanvasDocumentRequestSchema,
  UpdateCanvasDocumentRequestSchema,
} from '@dorkos/shared/room-schemas';
import { noopLogger } from '@dorkos/shared/logger';
import type { ApiEnv } from '../../http/api-chain.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { readOwnerAccount } from '../../services/core/auth/index.js';
import { getRoomService, RoomError } from '../../services/rooms/index.js';
import { roomCanvasWriteDoors } from '../../services/rooms/doors/room-canvas-write-doors.js';
import { viewerOf } from '../../services/rooms/__tests__/room-viewers.js';
import { installProgramReach } from '../../lib/program-reach/program-reach.js';
import { everyKeyReachesAll } from '../../lib/program-reach/__tests__/program-fixture.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { parseOrRefuse, roomRoute, type RoomCaller } from '../room-route.js';
import { ANA_PATH, roomAuthorInstall } from './room-author-harness.js';
import { doorsOf, ROWS, type Answer, type Row, type Write } from './room-writes-hand-routes.js';

/** The five deleted hand routes, as `git show e61e0abb75:apps/server/src/routes/room-canvas.ts` has them. */
function deletedCanvasRoutes(): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>();
  const VIEWING_IS_A_PERSONS =
    'can say what they are looking at. An agent’s face appears on a document because its turn read ' +
    'that document, not because it said so.';
  const roomOf = (c: Context<ApiEnv>) => c.req.param('id')!;
  const access = (
    c: Context<ApiEnv>,
    caller: RoomCaller,
    opts: { write?: boolean; personOnly?: string } = {}
  ): string => {
    const callerId = caller().id;
    const room = getRoomService().requireMembership(roomOf(c), caller.viewer());
    if (opts.write === true && room.archived) {
      throw new RoomError('ROOM_ARCHIVED', 'This room is archived');
    }
    if (opts.personOnly !== undefined) {
      getRoomService().requirePersonAuthor(callerId, opts.personOnly);
    }
    return callerId;
  };
  router.post('/:id/canvas', (c) => {
    const body = parseOrRefuse(c, OpenCanvasDocumentRequestSchema, readJsonBody(c));
    if (body instanceof Response) return body;
    return roomRoute(c, 'POST /:id/canvas', (caller) => {
      const callerId = access(c, caller, { write: true });
      const document = getRoomService().canvas.open(roomOf(c), callerId, body.content, {
        ...(body.pinned !== undefined ? { pinned: body.pinned } : {}),
        ...(body.channel ? { channel: body.channel } : {}),
      });
      return c.json(document, 201);
    });
  });
  router.post('/:id/canvas/viewing', (c) => {
    const body = parseOrRefuse(c, CanvasViewingRequestSchema, readJsonBody(c));
    if (body instanceof Response) return body;
    return roomRoute(c, 'POST /:id/canvas/viewing', (caller) => {
      const callerId = access(c, caller, { personOnly: VIEWING_IS_A_PERSONS });
      getRoomService().canvas.setViewing(roomOf(c), callerId, body.documentId);
      return c.body(null, 204);
    });
  });
  router.patch('/:id/canvas/:documentId', (c) => {
    const body = parseOrRefuse(c, UpdateCanvasDocumentRequestSchema, readJsonBody(c));
    if (body instanceof Response) return body;
    return roomRoute(c, 'PATCH /:id/canvas/:documentId', (caller) => {
      const callerId = access(c, caller, { write: true });
      const service = getRoomService();
      const roomId = roomOf(c);
      const documentId = c.req.param('documentId');
      let document = service.canvas.get(roomId, documentId);
      if (body.content !== undefined) {
        document = service.canvas.update(roomId, callerId, documentId, body.content);
      }
      if (body.pinned !== undefined) {
        document = service.canvas.pin(roomId, callerId, documentId, body.pinned);
      }
      if (body.activate === true) {
        document = service.canvas.activate(roomId, callerId, documentId);
      }
      if (!document) {
        throw new RoomError('CANVAS_DOCUMENT_NOT_FOUND', 'No such document on this room’s canvas');
      }
      return c.json(document);
    });
  });
  router.delete('/:id/canvas/:documentId', (c) =>
    roomRoute(c, 'DELETE /:id/canvas/:documentId', (caller) => {
      const callerId = access(c, caller, { write: true });
      getRoomService().canvas.close(roomOf(c), callerId, c.req.param('documentId'));
      return c.body(null, 204);
    })
  );
  router.post('/:id/canvas/:documentId/editing', (c) => {
    const body = parseOrRefuse(c, CanvasEditingRequestSchema, readJsonBody(c));
    if (body instanceof Response) return body;
    return roomRoute(c, 'POST /:id/canvas/:documentId/editing', (caller) => {
      const callerId = access(c, caller, { write: true });
      return c.json(
        getRoomService().canvas.heartbeat(
          roomOf(c),
          callerId,
          c.req.param('documentId'),
          body.editing
        )
      );
    });
  });
  return router;
}

// This file tests each door's own answer to a key, so its key reaches all chats.
beforeEach(() => everyKeyReachesAll());
afterEach(() => installProgramReach(null));

const install = roomAuthorInstall(() => {
  const registry = composeRegistry([{ name: 'rooms', capabilities: roomCanvasWriteDoors }], {
    logger: noopLogger,
    roomDeps: { rooms: getRoomService() } as never,
  });
  return [
    {
      path: '/',
      routes: createCapabilityHttpRoutes({
        registry: () => registry,
        capabilities: roomCanvasWriteDoors,
      }),
    },
    { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry) },
    { path: '/api/twin', routes: deletedCanvasRoutes() },
  ];
});
const doors = doorsOf(install);
type Door = keyof typeof doors;
const DOORS = ['hand', 'rest', 'invoke'] as const;

/** Ana is in the first and the last; the last is put away with a document on it. */
let room = '';
let ownersRoom = '';
let archived = '';
let owner = '';
let sam = '';

beforeAll(() => {
  const service = getRoomService();
  owner = service.authorRegistry.bindOwner(readOwnerAccount()!.id).id;
  sam = install.externalAuthorId();
  const viewer = viewerOf(service, owner);
  const make = (title: string, agentPaths: string[]) =>
    service.createRoom({ kind: 'channel', title, members: [sam], agentPaths }, viewer).id;
  room = make('Release train', [ANA_PATH]);
  ownersRoom = make('Owner notes', []);
  archived = make('Last year', [ANA_PATH]);
  service.canvas.open(archived, owner, { type: 'markdown', content: 'Old notes' });
  service.updateRoom(archived, viewer, { archived: true });
});

/** A write addressed to a room, and to a document on its canvas. */
type Make = (roomId: string, documentId: string, body?: object) => Write;
const open: Make = (
  roomId,
  _documentId,
  body = { content: { type: 'markdown', content: 'The plan' }, pinned: true }
) => ({
  id: 'rooms.open_canvas_document',
  method: 'post',
  path: `/${roomId}/canvas`,
  params: { roomId },
  body,
});
const change: Make = (
  roomId,
  documentId,
  body = { content: { type: 'markdown', content: 'Changed' }, pinned: true, activate: true }
) => ({
  id: 'rooms.change_canvas_document',
  method: 'patch',
  path: `/${roomId}/canvas/${documentId}`,
  params: { roomId, documentId },
  body,
});
const close: Make = (roomId, documentId) => ({
  id: 'rooms.close_canvas_document',
  method: 'delete',
  path: `/${roomId}/canvas/${documentId}`,
  params: { roomId, documentId },
  body: {},
});
const editing: Make = (roomId, documentId, body = { editing: true }) => ({
  id: 'rooms.mark_canvas_editing',
  method: 'post',
  path: `/${roomId}/canvas/${documentId}/editing`,
  params: { roomId, documentId },
  body,
});
const viewing: Make = (roomId, documentId, body = { documentId }) => ({
  id: 'rooms.mark_canvas_viewing',
  method: 'post',
  path: `/${roomId}/canvas/viewing`,
  params: { roomId },
  body,
});

/** Where a write goes, what it carries, and what happens just before it. */
interface Setup {
  readonly roomId?: string;
  readonly body?: object;
  readonly before?: (documentId: string) => void;
}

/** A value with what differs between two runs of one write taken out: ids and times. */
function settled(value: unknown): unknown {
  return JSON.parse(
    JSON.stringify(value ?? null)
      .replace(/[0-9A-HJKMNP-TV-Z]{26}/g, '<id>')
      .replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, '<id>')
      .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, '<time>')
  );
}

/** One write through one door, on a canvas holding one fresh document, and the canvas after it. */
async function through(door: Door, row: Row, make: Make, setup: Setup = {}) {
  const { roomId = room, body, before } = setup;
  const { canvas } = getRoomService();
  let documentId = canvas.list(roomId)[0]?.id ?? 'no-such-document';
  if (roomId === room) {
    for (const { id } of canvas.list(room)) canvas.close(room, owner, id);
    documentId = canvas.open(room, owner, { type: 'markdown', content: 'Notes' }).id;
  }
  before?.(documentId);
  const answer = await doors[door](row, make(roomId, documentId, body));
  return {
    status: answer.status,
    body: settled(answer.body) as Answer['body'],
    canvas: settled(canvas.list(roomId)),
  };
}

/** What the hand route answered, once both of the mount's doors are shown to match it. */
async function sameEverywhere(row: Row, make: Make, setup?: Setup): Promise<Answer> {
  const hand = await through('hand', row, make, setup);
  expect(await through('rest', row, make, setup)).toEqual(hand);
  const invoke = await through('invoke', row, make, setup);
  expect(invoke.canvas).toEqual(hand.canvas);
  // By id a success is always 200 with a body, so an empty 204 has nothing to compare there.
  expect(invoke.status).toBe(hand.status < 300 ? 200 : hand.status);
  if (hand.status !== 204) expect(invoke.body).toEqual(hand.body);
  return hand;
}

describe.each([
  ['rooms.open_canvas_document', open, 201, 201],
  ['rooms.change_canvas_document', change, 200, 200],
  ['rooms.close_canvas_document', close, 204, 204],
  ['rooms.mark_canvas_editing', editing, 200, 200],
  ['rooms.mark_canvas_viewing', viewing, 204, 403],
] as const)('%s answers as its hand route did', (id, make, person, agent) => {
  it.each(ROWS)('%s, in a room they are in', async (row) => {
    const { status } = await sameEverywhere(row, make);
    // With an owner set up, only their session or their network sign-in is a person here.
    const isPerson = row === 'owner' || row === 'network';
    expect(status).toBe(isPerson ? person : row === 'agent seat' ? agent : 401);
  });

  it('somebody not in the room gets the 404 an unknown room gets', async () => {
    const stranger = await sameEverywhere('agent seat', make, { roomId: ownersRoom });
    expect([stranger.status, stranger.body.code]).toEqual([404, 'room_not_found']);
    const unknown = await sameEverywhere('agent seat', make, { roomId: 'no-such-room' });
    expect([unknown.status, unknown.body]).toEqual([404, stranger.body]);
  });

  it('in an archived room', async () => {
    const answer = await sameEverywhere('owner', make, { roomId: archived });
    if (id === 'rooms.mark_canvas_viewing') expect(answer.status).toBe(204);
    else expect([answer.status, answer.body.code]).toEqual([409, 'room_archived']);
  });
});

it.each([
  ['rooms.open_canvas_document', open, { content: { type: 'nothing-we-show' } }],
  ['rooms.change_canvas_document', change, { pinned: 'yes' }],
  ['rooms.mark_canvas_editing', editing, { editing: 'yes' }],
  ['rooms.mark_canvas_viewing', viewing, { documentId: 7 }],
] as const)('%s answers a bad body 400 before it asks who is calling', async (_id, make, body) => {
  // An unverified token would be 401 if the caller were asked first.
  for (const door of DOORS) {
    const answer = await through(door, 'unverified', make, { body });
    expect([answer.status, answer.body.code]).toEqual([400, 'invalid_request']);
  }
});

describe('a change', () => {
  it('that asks for nothing still needs the room', async () => {
    const stranger = await sameEverywhere('agent seat', change, { roomId: ownersRoom, body: {} });
    expect(stranger.status).toBe(404);
    const putAway = await sameEverywhere('owner', change, { roomId: archived, body: {} });
    expect(putAway.status).toBe(409);
    expect((await sameEverywhere('owner', change, { body: {} })).status).toBe(200);
  });

  it.each([
    ['its content', { content: { type: 'markdown', content: 'New' } }],
    ['its pin', { pinned: true }],
    ['its place', { activate: true }],
  ])('of %s alone', async (_what, body) => {
    expect((await sameEverywhere('owner', change, { body })).status).toBe(200);
  });
});

const GONE: ReadonlyArray<readonly [string, Make]> = [
  ['a change', change],
  ['an empty change', (roomId, documentId) => change(roomId, documentId, {})],
  ['a close', close],
  ['an edit lock', editing],
  ['a look', viewing],
];
it.each(GONE)('%s, to a document that is gone', async (_what, make) => {
  const answer = await sameEverywhere('owner', (roomId) => make(roomId, 'no-such-document'));
  expect(answer.status).toBe(404);
});

it.each([
  ['a change', change],
  ['an edit lock', editing],
] as const)('%s is refused while somebody else is editing', async (_what, make) => {
  const answer = await sameEverywhere('owner', make, {
    before: (documentId) => {
      getRoomService().canvas.heartbeat(room, sam, documentId, true);
    },
  });
  expect([answer.status, answer.body.code]).toEqual([409, 'conflict']);
});
