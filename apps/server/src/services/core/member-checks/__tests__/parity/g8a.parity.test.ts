/**
 * G8a's parity rows on a Mac (spec `member-checks` V12, V27): per cell and door, today's sites and
 * `memberMay` give `g8a-answers.ts`; the room list and search routes hand their sites the same.
 */
import type { IncomingMessage } from 'node:http';
import { Hono } from 'hono';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiEnv } from '../../../../../http/api-chain.js';
import { installProgramReach } from '../../../../../lib/program-reach/program-reach.js';
import { everyKeyReachesAll } from '../../../../../lib/program-reach/__tests__/program-fixture.js';
import roomRoutes from '../../../../../routes/rooms.js';
import { roomDoorGroup } from '../../../../../http/__tests__/composed-listener.js';
import { PROBLEM_BY_CODE } from '../../../../../routes/room-error-response.js';
import { searchGroup } from '../../../../../routes/__tests__/search-group.js';
import type { RoomErrorCode } from '../../../../rooms/index.js';
import { authRequiredBody, decideSessionGate } from '../../../auth/session-gate.js';
import { markIngress } from '../../../remote/ingress-mark.js';
import { G10_EXTRA_CELLS, PARITY_CELLS, requestFactsOf, type ParityCell } from './caller-matrix.js';
import { G8A_ANSWERS } from './g8a-answers.js';
import { enterG8a, G8A_ROOMS, memberG8a, todayG8a } from './g8a-sites.js';
import type { RoomVisibility } from '../../../../rooms/service/room-visibility.js';
import type { RoomStore } from '../../../../rooms/room-store.js';
import { RoomError } from '../../../../rooms/index.js';
import { closeParityWorld, enterPosture, openParityWorld, type ParityWorld } from './posture.js';

let world: ParityWorld;
beforeAll(() => (world = openParityWorld()));
afterAll(() => closeParityWorld(world));
// Spec right, setup changes (§8.7): this file tests each door's own answer to a key, so its key reaches all chats.
beforeEach(() => everyKeyReachesAll());
afterEach(() => installProgramReach(null));

const ROWS = [...PARITY_CELLS, ...G10_EXTRA_CELLS].flatMap((cell) =>
  (['route', 'capability'] as const).map((door, at) => ({ cell, door, id: cell.id, at }))
);

describe('G8a, at each door', () => {
  it.each(ROWS)('today: $id, $door', ({ cell, door, at }) => {
    // Purpose: fails if any G8a site, or the ladder before them, answers this cell off the literal.
    expect(todayG8a(world, cell, door)).toEqual(G8A_ANSWERS[cell.id][at]);
  });

  it.each(ROWS)('memberMay: $id, $door', ({ cell, door, at }) => {
    // Purpose: fails if memberMay's rooms.see_every_room differs from today's seesEveryRoom.
    const want = G8A_ANSWERS[cell.id][at]!;
    expect(memberG8a(world, cell, door)).toEqual('refuse' in want ? want : want[0]);
  });
});

describe('membership keeps the author id, and answers as canSee and the roster together', () => {
  // Membership is a fact about an author, so the membership family takes the viewer's author id
  // (member checks G8a, the architect's and Security's ruling): `requireMemberRoom` must equal
  // the real `canSee` over the cell's own viewer AND a roster row, in every cell, before and
  // after the mirrors arrive. A change to canSee's rule turns this red; decide then whether
  // membership follows.
  it.each(ROWS)('$id, $door', ({ cell, door }) => {
    let entered: ReturnType<typeof enterG8a>;
    try {
      entered = enterG8a(world, cell, door);
    } catch (err) {
      if (err instanceof RoomError) return; // the ladder refused this cell: no viewer to ask
      throw err;
    }
    const { service, author, viewer, mirror } = entered;
    const parts = (service as unknown as { parts: { visibility: RoomVisibility } }).parts;
    const store = (parts.visibility as unknown as { store: RoomStore }).store;
    const answers = () =>
      G8A_ROOMS.map((id) => {
        let member: boolean;
        try {
          parts.visibility.requireMemberRoom(id, viewer.authorId);
          member = true;
        } catch {
          member = false;
        }
        const both = parts.visibility.canSee(id, viewer) && store.getMember(id, author.id) !== null;
        return [member, both];
      });
    const before = answers();
    mirror();
    for (const [member, both] of [...before, ...answers()]) expect(member).toBe(both);
  });
});

/** A cell's GET through the real room list or search route, or the session gate's 401 first. */
async function door(cell: ParityCell, path: string) {
  let scope: unknown;
  const facts = requestFactsOf(cell, 'GET');
  const app = new Hono<ApiEnv>().use(async (c, next) => {
    if (!cell.reachesApi && !(await decideSessionGate('GET', c.req.path, facts)).allowed) {
      return c.json(authRequiredBody(facts.ingress), 401);
    }
    c.set('user', facts.user);
    c.set('agentIdentity', facts.agentIdentity);
    await next();
  });
  app.route('/', roomDoorGroup().routes); // `GET /api/rooms` is on the mount (DOR-4978)
  app.route('/api/rooms', roomRoutes);
  const answer = (asked: { rooms: unknown }) => ({ ok: true, response: (scope = asked.rooms) });
  app.route('/', searchGroup(answer as never).routes); // so is `GET /api/search`
  const incoming = { headers: facts.headers, socket: { remoteAddress: facts.peerAddress } };
  if (facts.ingress !== 'direct') markIngress(incoming as IncomingMessage, facts.ingress);
  const outgoing = { headersSent: false, writableEnded: false, destroyed: false };
  const response = await app.request(path, {}, { incoming, outgoing });
  const body = await response.json();
  if (body.code === 'AUTH_REQUIRED') return { status: response.status, code: body.code };
  if (body.code) return { code: body.code, detail: body.detail };
  if (path.startsWith('/api/search'))
    return scope instanceof Map ? Object.fromEntries(scope) : scope;
  return G8A_ROOMS.map((id) => (body.rooms as { id: string }[]).some((room) => room.id === id));
}

describe.each([...PARITY_CELLS, ...G10_EXTRA_CELLS])('the doors: $id', (cell) => {
  it('GET /api/rooms and GET /api/search hand their sites what the route door says', async () => {
    // Purpose: fails if either route lists, scopes or refuses this cell off the route literal, or a
    // cell the session gate answers first gets past its 401 (Security S7).
    const want = G8A_ANSWERS[cell.id][0]!;
    const asked = async () => [await door(cell, '/api/rooms'), await door(cell, '/api/search?q=a')];
    if (!cell.reachesApi) {
      enterPosture(world, cell);
      return expect(await asked()).toEqual(Array(2).fill({ status: 401, code: 'AUTH_REQUIRED' }));
    }
    if ('refuse' in want) {
      enterPosture(world, cell);
      const { code } = PROBLEM_BY_CODE[want.refuse as RoomErrorCode];
      return expect(await asked()).toEqual(Array(2).fill({ code, detail: want.words }));
    }
    const { mirror } = enterG8a(world, cell, 'route');
    const before = await asked();
    mirror();
    expect([before, await asked()]).toEqual([0, 1].map((at) => [want[3][at], want[4][at]]));
  });
});
