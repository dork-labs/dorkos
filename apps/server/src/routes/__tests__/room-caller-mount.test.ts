/**
 * The room routes' own caller on the capability mount (`http.roomCaller`,
 * DOR-4978): a moved room route answers every caller what its hand route did,
 * on its REST path and on `/invoke`.
 *
 * The moved reads (`GET /api/rooms/{id}/repo/status`,
 * `GET /api/rooms/{id}/members/{authorId}/reseat-options`, and of the room reads
 * `GET /api/rooms/{id}`, `/sessions` and `/entries`) are compared, caller by
 * caller, with their deleted hand routes, rebuilt here word for word on
 * `roomRoute`. The moved writes have their own matrix (`room-control-mount.test.ts`).
 * Each row asserts status, code, sentence and body.
 *
 * @vitest-environment node
 */
import { beforeAll, describe, expect, it, beforeEach, afterEach } from 'vitest';
import { Hono } from 'hono';
import { z } from 'zod';
import { noopLogger } from '@dorkos/shared/logger';
import { problem } from '@dorkos/http-kit';
import { ListRoomEntriesQuerySchema } from '@dorkos/shared/room-schemas';
import { RoomFilesQuerySchema } from '@dorkos/shared/room-files';
import type { Test } from '@dorkos/test-utils/supertest';
import {
  composeRegistry,
  defineCapability,
  type CapabilityDomain,
} from '../../services/core/capabilities/index.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import {
  getRoomFilesService,
  getRoomService,
  setRoomMergeService,
  tryGetRoomRepoService,
} from '../../services/rooms/index.js';
import {
  readCanvasDiffReview,
  REVIEWING_IS_A_PERSONS,
} from '../../services/rooms/canvas/canvas-diff-review.js';
import { canvasDiffReviewDeps } from '../../services/rooms/canvas/read-room-canvas.js';
import {
  RoomMergeService,
  type RoomMergeServiceDeps,
} from '../../services/rooms/repo/room-merge-service.js';
import { repoStatusCapability } from '../../services/rooms/repo/repo-status-capability.js';
import { reseatCapabilities } from '../../services/rooms/reseat/reseat-capabilities.js';
import { roomReadDoors } from '../../services/rooms/doors/room-read-doors.js';
import { roomFileReadDoors } from '../../services/rooms/doors/room-file-read-doors.js';
import { roomCanvasReadDoors } from '../../services/rooms/doors/room-canvas-read-doors.js';
import { RoomError } from '../../services/rooms/index.js';
import { readQuery } from '../../http/request-query.js';
import { readOwnerAccount } from '../../services/core/auth/index.js';
import { viewerOf } from '../../services/rooms/__tests__/room-viewers.js';
import type { ApiEnv } from '../../http/api-chain.js';
import { parseOrRefuse, roomRoute } from '../room-route.js';
import { ANA_PATH, roomAuthorInstall, type CallerKind } from './room-author-harness.js';
import { installProgramReach } from '../../lib/program-reach/program-reach.js';
import { everyKeyReachesAll } from '../../lib/program-reach/__tests__/program-fixture.js';

// Spec right, setup changes (§8.7): this file tests each door's own answer to a key, so its key reaches all chats.
beforeEach(() => everyKeyReachesAll());
afterEach(() => installProgramReach(null));

/** A merge service whose only room has no files: membership decides, then "no files". */
const mergeDeps: Pick<RoomMergeServiceDeps, 'enabled' | 'requireMembership'> = {
  enabled: () => true,
  requireMembership: (roomId, viewer) => getRoomService().requireMembership(roomId, viewer),
};
const merges = new RoomMergeService({
  ...mergeDeps,
  store: { getRow: () => null },
} as unknown as RoomMergeServiceDeps);

/** The deleted hand routes, as they were (`git show a3dc5cb34d:apps/server/src/routes/…`). */
function deletedHandRoutes(): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>();
  router.get('/:id/repo/status', (c) =>
    roomRoute(c, 'GET /:id/repo/status', async (caller) =>
      c.json(await merges.status(c.req.param('id'), caller.viewer()))
    )
  );
  router.get('/:id/members/:authorId/reseat-options', (c) =>
    roomRoute(c, 'GET /:id/members/:authorId/reseat-options', async (caller) =>
      c.json(
        await getRoomService().reseatOptions(
          c.req.param('id'),
          c.req.param('authorId'),
          caller.viewer()
        )
      )
    )
  );
  // `routes/rooms.ts` before the room reads moved (DOR-4978).
  router.get('/:id', (c) =>
    roomRoute(c, 'GET /:id', (caller) => {
      const room = getRoomService().getRoom(c.req.param('id'), caller.viewer());
      if (!room) return problem(c, 'room_not_found', { detail: 'No such room.' });
      return c.json(room);
    })
  );
  router.get('/:id/sessions', (c) =>
    roomRoute(c, 'GET /:id/sessions', (caller) => {
      const viewer = caller();
      const bindings = getRoomService().listRoomSessions(c.req.param('id'), caller.viewer());
      if (viewer.kind !== 'human') {
        throw new RoomError('PEOPLE_ONLY', "Only a person can see where a room's work runs.");
      }
      return c.json({ bindings });
    })
  );
  router.get('/:id/entries', (c) => {
    const query = parseOrRefuse(c, ListRoomEntriesQuerySchema, readQuery(c));
    if (query instanceof Response) return query;
    return roomRoute(c, 'GET /:id/entries', (caller) =>
      c.json(getRoomService().listEntryPage(c.req.param('id'), caller.viewer(), query))
    );
  });
  // `routes/room-files.ts` and `routes/room-canvas.ts` before the room reads moved (DOR-4978).
  router.get('/:id/files', (c) =>
    roomRoute(c, 'GET /:id/files', async (caller) => {
      caller();
      const query = parseOrRefuse(c, RoomFilesQuerySchema, readQuery(c));
      if (query instanceof Response) return query;
      getRoomService().assertCanReadFiles(c.req.param('id'), caller.viewer());
      return c.json(await getRoomFilesService().list(c.req.param('id'), query.path));
    })
  );
  router.get('/:id/canvas', (c) =>
    roomRoute(c, 'GET /:id/canvas', (caller) => {
      caller();
      getRoomService().requireMembership(c.req.param('id'), caller.viewer());
      return c.json({ documents: getRoomService().canvas.list(c.req.param('id')) });
    })
  );
  router.get('/:id/canvas/:documentId', (c) =>
    roomRoute(c, 'GET /:id/canvas/:documentId', (caller) => {
      caller();
      getRoomService().requireMembership(c.req.param('id'), caller.viewer());
      const document = getRoomService().canvas.get(c.req.param('id'), c.req.param('documentId'));
      if (!document) {
        return problem(c, 'not_found', { detail: 'No such document on this room’s canvas.' });
      }
      return c.json(document);
    })
  );
  // The canvas review's read, before it moved to `/canvas/documents/:documentId/diff`.
  router.get('/:id/canvas/:documentId/diff', (c) =>
    roomRoute(c, 'GET /:id/canvas/:documentId/diff', async (caller) => {
      const callerId = caller().id;
      getRoomService().requireMembership(c.req.param('id'), caller.viewer());
      getRoomService().requirePersonAuthor(callerId, REVIEWING_IS_A_PERSONS);
      const deps = canvasDiffReviewDeps({
        rooms: getRoomService(),
        files: getRoomFilesService,
        worktreesPath: (id) => tryGetRoomRepoService()?.worktreesPathFor(id) ?? null,
      });
      return c.json(await readCanvasDiffReview(deps, c.req.param('id'), c.req.param('documentId')));
    })
  );
  return router;
}

function groups() {
  const domains: CapabilityDomain[] = [
    {
      name: 'rooms',
      capabilities: [
        repoStatusCapability,
        reseatCapabilities[0]!,
        ...roomReadDoors,
        ...roomFileReadDoors,
        ...roomCanvasReadDoors,
      ],
    },
  ];
  const registry = composeRegistry(domains, {
    logger: noopLogger,
    roomDeps: { rooms: getRoomService(), merges } as never,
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

/** Room A: the owner and Ana's seat. Room B: the owner only. */
let roomA = '';
let roomB = '';
let anaAuthor = '';

beforeAll(() => {
  setRoomMergeService(merges);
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

type Method = 'get';
/** One request as one caller: the revoked agent rides beside the six harness kinds. */
function ask(row: Row | 'revoked agent', method: Method | 'post', url: string): Test {
  return row === 'revoked agent'
    ? install.asRevokedAgent(method, url)
    : install.as(KIND[row], method, url);
}

/** What a door answered, in full: status, code, sentence and body. */
async function answerOf(req: Test, body?: object) {
  const res = await (body ? req.send(body) : req);
  return { status: res.status, code: res.body?.code, detail: res.body?.detail, body: res.body };
}

/** The same request through the hand route, the REST path and `/invoke`. */
async function threeDoors(
  row: Row | 'revoked agent',
  method: Method,
  urls: { hand: string; rest: string },
  invoke: { id: string; input: object }
) {
  return {
    hand: await answerOf(ask(row, method, urls.hand)),
    rest: await answerOf(ask(row, method, urls.rest)),
    invoke: await answerOf(ask(row, 'post', `/api/capabilities/${invoke.id}/invoke`), invoke.input),
  };
}

const ROWS = [
  'owner',
  'person, login off',
  'agent seat',
  'program key',
  'network',
  'unverified',
  'revoked agent',
] as const;

describe('GET /api/rooms/{id}/repo/status answers as its hand route did', () => {
  // [row, room, the hand route's status and code]
  const MATRIX: ReadonlyArray<readonly [(typeof ROWS)[number], 'A' | 'B', number, string]> = [
    ['owner', 'A', 409, 'conflict'],
    ['person, login off', 'A', 409, 'conflict'],
    ['agent seat', 'A', 409, 'conflict'],
    ['program key', 'A', 409, 'conflict'],
    ['network', 'A', 409, 'conflict'],
    ['unverified', 'A', 401, 'agent_identity_unverified'],
    ['revoked agent', 'A', 401, 'agent_identity_unverified'],
    // A non-member: Ana is not on room B's roster, so the room is not there for her.
    ['agent seat', 'B', 404, 'room_not_found'],
    ['owner', 'B', 409, 'conflict'],
  ];

  it.each(MATRIX)('%s on room %s', async (row, room, status, code) => {
    const id = room === 'A' ? roomA : roomB;
    const doors = await threeDoors(
      row,
      'get',
      { hand: `/api/twin/${id}/repo/status`, rest: `/api/rooms/${id}/repo/status` },
      { id: 'rooms.repo_status', input: { roomId: id } }
    );
    expect([doors.hand.status, doors.hand.code]).toEqual([status, code]);
    expect(doors.rest).toEqual(doors.hand);
    expect(doors.invoke).toEqual(doors.hand);
  });
});

describe('GET /api/rooms/{id}/members/{authorId}/reseat-options answers as its hand route did', () => {
  it.each(ROWS)('%s', async (row) => {
    const path = `${roomA}/members/${anaAuthor}/reseat-options`;
    const doors = await threeDoors(
      row,
      'get',
      { hand: `/api/twin/${path}`, rest: `/api/rooms/${path}` },
      { id: 'rooms.reseat_options', input: { roomId: roomA, agentId: anaAuthor } }
    );
    expect(doors.rest).toEqual(doors.hand);
    expect(doors.invoke).toEqual(doors.hand);
    // An agent asking about a seat from no turn it can show is refused, as on the hand route.
    if (row === 'agent seat') expect(doors.hand.code).toBe('person_only');
    if (row === 'unverified' || row === 'revoked agent') expect(doors.hand.status).toBe(401);
  });
});

describe('GET /api/rooms/{id} answers as its hand route did', () => {
  it.each(ROWS.flatMap((row) => [[row, 'A'] as const, [row, 'B'] as const]))(
    '%s on room %s',
    async (row, room) => {
      const id = room === 'A' ? roomA : roomB;
      const doors = await threeDoors(
        row,
        'get',
        { hand: `/api/twin/${id}`, rest: `/api/rooms/${id}` },
        { id: 'rooms.read_room', input: { roomId: id } }
      );
      expect(doors.rest).toEqual(doors.hand);
      expect(doors.invoke).toEqual(doors.hand);
      // Ana is not on room B's roster: its own refusal, word for word.
      if (row === 'agent seat' && room === 'B') {
        expect([doors.hand.status, doors.hand.detail]).toEqual([404, 'No such room.']);
      }
    }
  );
});

describe('GET /api/rooms/{id}/sessions answers as its hand route did', () => {
  it.each(ROWS)('%s', async (row) => {
    const doors = await threeDoors(
      row,
      'get',
      { hand: `/api/twin/${roomA}/sessions`, rest: `/api/rooms/${roomA}/sessions` },
      { id: 'rooms.list_agent_chats', input: { roomId: roomA } }
    );
    expect(doors.rest).toEqual(doors.hand);
    expect(doors.invoke).toEqual(doors.hand);
    if (row === 'agent seat') expect(doors.hand.status).toBe(403);
  });
});

describe('GET /api/rooms/{id}/entries answers as its hand route did', () => {
  // A good page, and a bad one: the hand route parsed its query before it asked who was
  // calling, so a bad page answers 400 even to a token that does not verify ('after-input').
  it.each(ROWS.flatMap((row) => [[row, 2] as const, [row, 0] as const]))(
    '%s, limit %d',
    async (row, limit) => {
      const doors = await threeDoors(
        row,
        'get',
        {
          hand: `/api/twin/${roomA}/entries?limit=${limit}`,
          rest: `/api/rooms/${roomA}/entries?limit=${limit}`,
        },
        { id: 'rooms.list_entries', input: { roomId: roomA, limit } }
      );
      expect(doors.rest).toEqual(doors.hand);
      expect(doors.invoke).toEqual(doors.hand);
      if (limit === 0) expect(doors.hand.status).toBe(400);
    }
  );
});

describe('the room files and canvas reads answer as their hand routes did', () => {
  // Room B has only the owner on it, so Ana's seat must get the 404 a missing room gets: an agent
  // cannot tell a room it is not on from no room at all. Room A has no such document, and this
  // test sets up no files service, so a caller allowed past the room check meets the same error
  // at every door.
  const READS = [
    ['files', 'rooms.list_files', {}],
    ['canvas', 'rooms.list_canvas', {}],
    ['canvas/no-such-doc', 'rooms.read_canvas_document', { documentId: 'no-such-doc' }],
  ] as const;
  it.each(
    ROWS.flatMap((row) =>
      READS.flatMap((read) => [[row, read, 'A'] as const, [row, read, 'B'] as const])
    )
  )('%s, %j, room %s', async (row, [path, id, extra], room) => {
    const roomId = room === 'A' ? roomA : roomB;
    const doors = await threeDoors(
      row,
      'get',
      { hand: `/api/twin/${roomId}/${path}`, rest: `/api/rooms/${roomId}/${path}` },
      { id, input: { roomId, ...extra } }
    );
    expect(doors.rest).toEqual(doors.hand);
    expect(doors.invoke).toEqual(doors.hand);
    if (row === 'agent seat' && room === 'B') {
      expect([doors.hand.status, doors.hand.code]).toEqual([404, 'room_not_found']);
    }
  });
});

describe('the canvas review’s read answers at its new path as its hand route did', () => {
  // A person's read: Ana's seat is refused 403 on room A and 404 on room B, where she is not on
  // the roster. A person past both gates meets the review's own refusal: a missing document
  // answers 404, a document that is not a diff answers 400.
  let notADiff = '';
  beforeAll(() => {
    const service = getRoomService();
    const owner = service.authorRegistry.bindOwner(readOwnerAccount()!.id).id;
    notADiff = service.canvas.open(roomA, owner, { type: 'json', data: {} } as never).id;
  });
  it.each(
    ROWS.flatMap((row) =>
      ['A', 'B'].flatMap((room) => [
        [row, room, 'no-such-doc'] as const,
        [row, room, 'not-a-diff'] as const,
      ])
    )
  )('%s on room %s, %s', async (row, room, doc) => {
    const roomId = room === 'A' ? roomA : roomB;
    const documentId = doc === 'no-such-doc' ? doc : notADiff;
    const doors = await threeDoors(
      row,
      'get',
      {
        hand: `/api/twin/${roomId}/canvas/${documentId}/diff`,
        rest: `/api/rooms/${roomId}/canvas/documents/${documentId}/diff`,
      },
      { id: 'rooms.read_canvas_diff', input: { roomId, documentId } }
    );
    expect(doors.rest).toEqual(doors.hand);
    expect(doors.invoke).toEqual(doors.hand);
    if (row === 'agent seat') {
      expect([doors.hand.status, doors.hand.code]).toEqual(
        room === 'B' ? [404, 'room_not_found'] : [403, 'person_only']
      );
    }
    if (row === 'owner' && room === 'A') {
      expect(doors.hand.status).toBe(doc === 'no-such-doc' ? 404 : 400);
    }
  });
});

describe('the declaration', () => {
  it('refuses the room routes’ caller beside an MCP surface it is not listed for', () => {
    const declared = defineCapability({
      id: 'probe.room_tool',
      title: 'A room tool',
      description: 'Test probe.',
      tier: 'observe',
      area: null,
      areaNote: 'a test probe',
      input: z.object({}),
      output: z.unknown(),
      surfaces: {
        mcp: { toolName: 'probe_room_tool', servers: ['external'] },
        http: { method: 'get', path: '/api/probe/room-tool', roomCaller: true },
      },
      invoke: async () => null,
    });
    expect(() =>
      composeRegistry([{ name: 'probe', capabilities: [declared] }], { logger: noopLogger })
    ).toThrow(/an MCP call has none of/);
  });

  it('hands no room caller to a call that did not come through an HTTP door', async () => {
    let seen: unknown = 'not run';
    const registry = composeRegistry(
      [
        {
          name: 'probe',
          capabilities: [
            defineCapability({
              id: 'probe.in_process',
              title: 'Reads the room caller',
              description: 'Test probe.',
              tier: 'observe',
              area: null,
              areaNote: 'a test probe',
              input: z.object({}).catchall(z.unknown()),
              output: z.unknown(),
              surfaces: {
                http: { method: 'get', path: '/api/probe/in-process', roomCaller: true },
              },
              invoke: async (_deps, _input, context) => {
                seen = context.roomCaller;
              },
            }),
          ],
        },
      ],
      { logger: noopLogger }
    );
    // A look-alike handed in by a caller is dropped: only the mount mints the pass.
    await registry.invoke('probe.in_process', {}, {
      roomCallerPass: { fact: { author: { id: 'forged', kind: 'human' } } },
    } as never);
    expect(seen).toBeUndefined();
  });
});
