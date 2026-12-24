/**
 * A capability's own refusals (`ownRefusals` in `capability-definition.ts`, DOR-4978): a moved
 * hand route's refusal answers its exact status, code and sentence on the REST path and on
 * `/invoke` alike. The oracle is each hand route's answer as it wrote it
 * (`problem(c, code, { detail })`), built here with the same helper. The rooms run on a real
 * install (`room-author-harness.ts`), asked by the owner.
 *
 * @vitest-environment node
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { problemBody } from '@dorkos/http-kit';
import { noopLogger } from '@dorkos/shared/logger';
import { composeRegistry, defineCapability } from '../../services/core/capabilities/index.js';
import { ownRefusals } from '../../services/core/capabilities/capability-definition.js';
import { roomReadDoorsDomain } from '../../services/rooms/doors/index.js';
import { getRoomService } from '../../services/rooms/index.js';
import { readOwnerAccount } from '../../services/core/auth/index.js';
import { viewerOf } from '../../services/rooms/__tests__/room-viewers.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { roomAuthorInstall } from './room-author-harness.js';

function groups() {
  const registry = composeRegistry([roomReadDoorsDomain], {
    logger: noopLogger,
    roomDeps: { rooms: getRoomService() } as never,
  });
  return [
    {
      path: '/',
      routes: createCapabilityHttpRoutes({
        registry: () => registry,
        capabilities: roomReadDoorsDomain.capabilities,
      }),
    },
    { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry) },
  ];
}
const install = roomAuthorInstall(groups);

/** A room the owner is in, with nothing on its canvas. */
let roomId = '';
beforeAll(() => {
  const service = getRoomService();
  const owner = service.authorRegistry.bindOwner(readOwnerAccount()!.id).id;
  roomId = service.createRoom(
    { kind: 'channel', title: 'Bare table', members: [], agentPaths: [] },
    viewerOf(service, owner)
  ).id;
});

/** One route as its hand route was and as the mount serves it. */
interface Case {
  readonly name: string;
  readonly rest: () => string;
  readonly id: string;
  readonly input: () => object;
  /** What the hand route answered, as it wrote it. */
  readonly hand: ReturnType<typeof problemBody>;
}

const CASES: Case[] = [
  {
    name: 'GET /api/rooms/{id}, no such room',
    rest: () => '/api/rooms/no-such-room',
    id: 'rooms.read_room',
    input: () => ({ roomId: 'no-such-room' }),
    // routes/rooms.ts, before the move.
    hand: problemBody('room_not_found', { detail: 'No such room.' }),
  },
  {
    name: 'GET /api/rooms/{id}/canvas/{documentId}, no such document',
    rest: () => `/api/rooms/${roomId}/canvas/no-such-document`,
    id: 'rooms.read_canvas_document',
    input: () => ({ roomId, documentId: 'no-such-document' }),
    // routes/room-canvas.ts, before the move.
    hand: problemBody('not_found', { detail: 'No such document on this room’s canvas.' }),
  },
];

describe('a capability answers its hand route’s own refusal', () => {
  describe.each(CASES)('$name', (c) => {
    it.each(['rest', 'invoke'] as const)('through %s', async (door) => {
      const res =
        door === 'rest'
          ? await install.as('person, login on', 'get', c.rest())
          : await install
              .as('person, login on', 'post', `/api/capabilities/${c.id}/invoke`)
              .send(c.input());
      expect(res.status).toBe(c.hand.status);
      expect(res.headers['content-type']).toContain('application/problem+json');
      expect({ code: res.body.code, detail: res.body.detail }).toEqual({
        code: c.hand.code,
        detail: c.hand.detail,
      });
    });
  });
});

describe('ownRefusals', () => {
  it('documents each status once, with its sentences', () => {
    const { httpErrors } = ownRefusals({
      GONE: { status: 404, code: 'not_found', detail: 'Gone.', when: 'it is gone' },
      UNREACHABLE: {
        status: 502,
        code: 'upstream_unavailable',
        detail: 'Down.',
        when: 'the service is down',
      },
    });
    expect(httpErrors[404]).toEqual({
      description: '`not_found`: it is gone.',
      says: { GONE: { code: 'not_found', detail: 'Gone.' } },
    });
    expect(httpErrors[502]?.says).toEqual({
      UNREACHABLE: { code: 'upstream_unavailable', detail: 'Down.' },
    });
  });

  it('is refused at compose when a code’s status is not the declared one', () => {
    const wrong = ownRefusals({
      GONE: { status: 409, code: 'not_found', detail: 'Gone.', when: 'it is gone' },
    });
    const capability = defineCapability({
      id: 'probe.read',
      title: 'Read a probe',
      description: 'A probe for the compose check.',
      tier: 'observe',
      area: null,
      areaNote: 'a test probe',
      input: z.object({}),
      output: z.null(),
      surfaces: { http: { method: 'get', path: '/api/probe' } },
      httpErrors: wrong.httpErrors,
      invoke: async () => null,
    });
    expect(() =>
      composeRegistry([{ name: 'probe', capabilities: [capability] }], { logger: noopLogger })
    ).toThrow('`not_found` is not a 409 code.');
  });
});
