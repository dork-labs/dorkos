/**
 * `http.roomCallerDoor`: a chat's own route keeps its own name when the mount resolves who is
 * calling, so every caller hears what its hand route's resolver said, on both doors.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { z } from 'zod';
import { noopLogger } from '@dorkos/shared/logger';
import type { HttpRoomCallerDoor, HttpSurface } from '@dorkos/shared/capabilities';
import type { Test } from '@dorkos/test-utils/supertest';
import type { ApiEnv } from '../../http/api-chain.js';
import { honoRequestFacts } from '../../http/request-facts.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { installProgramReach } from '../../lib/program-reach/program-reach.js';
import { everyKeyReachesAll } from '../../lib/program-reach/__tests__/program-fixture.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { callerAccessOf } from '../caller-access.js';
import { resolveCallerViewer } from '../room-caller.js';
import { sendRoomError } from '../room-error-response.js';
import { probe } from './mount-piece-harness.js';
import { CALLER_KINDS, roomAuthorInstall, type CallerKind } from './room-author-harness.js';

beforeEach(() => everyKeyReachesAll());
afterEach(() => installProgramReach(null));

const who: Parameters<typeof probe>[2] = (_input, context) => ({
  kind: context.roomCaller?.author.kind,
});
const door = (name: string, method: 'get' | 'post', extra: Partial<HttpSurface>) =>
  probe(`probe.${name}`, { method, path: `/api/probe-${name}`, roomCaller: true, ...extra }, who);
const capabilities = [
  door('read', 'get', { roomCallerDoor: 'session-canvas' }),
  door('write', 'post', { roomCallerDoor: 'session-canvas' }),
  door('continue', 'post', { roomCallerDoor: 'session-continue' }),
  door('room', 'get', {}),
  // As a room write whose hand route checked its body first.
  probe(
    'probe.body-first',
    { method: 'post', path: '/api/probe-body-first', roomCaller: 'after-input' },
    who,
    z.object({ text: z.string() })
  ),
];

/** The resolver as the chat routes call it by hand. */
const hand = new Hono<ApiEnv>();
const by =
  (named: HttpRoomCallerDoor | 'room-route') => (c: Parameters<typeof honoRequestFacts>[0]) => {
    try {
      const { author } = resolveCallerViewer(
        honoRequestFacts(c),
        callerAccessOf(c.req.method),
        named
      );
      return c.json({ kind: author.kind });
    } catch (err) {
      return sendRoomError(c, err, named, () => false);
    }
  };
hand.get('/read', by('session-canvas'));
hand.post('/write', by('session-canvas'));
hand.post('/continue', by('session-continue'));
hand.get('/room', by('room-route'));

const install = roomAuthorInstall(() => {
  const registry = composeRegistry([{ name: 'probe', capabilities }], { logger: noopLogger });
  return [
    {
      path: '/',
      routes: createCapabilityHttpRoutes({ registry: () => registry, capabilities }),
    },
    { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry) },
    { path: '/api/hand', routes: hand },
  ];
});

const ROUTES = [
  ['read', 'get'],
  ['write', 'post'],
  ['continue', 'post'],
  ['room', 'get'],
] as const;
const answer = async (sent: Test) => {
  const { status, body } = await sent;
  return { status, code: body.code, detail: body.detail, kind: body.kind };
};

describe('http.roomCallerDoor', () => {
  const rows = CALLER_KINDS.flatMap((kind) =>
    ROUTES.map(([name, method]) => ({ kind, name, method }))
  );
  it.each(rows)('$kind on $name hears the hand resolver on both doors', async (row) => {
    const { kind, name, method } = row;
    // A write that declares no network mode never reaches the resolver from the network.
    const want =
      kind === 'network' && method === 'post'
        ? { status: 403, code: 'not_from_network', detail: 'Do this at this computer.' }
        : await answer(install.as(kind, method, `/api/hand/${name}`));
    expect(await answer(install.as(kind, method, `/api/probe-${name}`))).toEqual(want);
    const invoked = install.as(kind, 'post', `/api/capabilities/probe.${name}/invoke`).send({});
    expect(await answer(invoked)).toEqual(want);
  });

  it('refuses a token nobody can verify, whichever door it names', async () => {
    for (const [name, method] of ROUTES) {
      const res = await install.as('unverified token', method, `/api/probe-${name}`);
      expect([res.status, res.body.kind]).toEqual([401, undefined]);
    }
  });

  it('refuses an approval token only where the hand route did: at the room routes', async () => {
    const asked = (url: string) =>
      install.as('person, login on' satisfies CallerKind, 'get', url).set('X-DorkOS-Approval', 'x');
    expect((await asked('/api/probe-room')).status).toBe((await asked('/api/hand/room')).status);
    expect((await asked('/api/probe-room')).status).toBeGreaterThanOrEqual(400);
    expect((await asked('/api/probe-read')).status).toBe((await asked('/api/hand/read')).status);
  });

  it('checks the body first, then asks the room for the caller, before a key meets its level', async () => {
    // A made-up write has no key answer, so a key that got as far as its level would hear that.
    for (const url of ['/api/probe-body-first', '/api/capabilities/probe.body-first/invoke']) {
      const send = (body: object) => install.as('program key', 'post', url).send(body);
      const bad = await send({});
      expect([bad.status, bad.body.code]).toEqual([400, 'invalid_request']);
      const good = await send({ text: 'hello' });
      expect([good.status, good.body.code]).toEqual([401, 'person_session_required']);
    }
  });

  it('refuses to build a mount for a door with no caller, or off the list', () => {
    const build = (extra: object) => () =>
      createCapabilityHttpRoutes({
        registry: () => undefined,
        capabilities: [
          probe('probe.bad', { method: 'get', path: '/api/probe-bad', ...extra } as HttpSurface),
        ],
      });
    expect(build({ roomCallerDoor: 'session-canvas' })).toThrow(/asks for the caller/);
    expect(build({ roomCaller: true, roomCallerDoor: 'profile' })).toThrow(/closed list/);
  });
});
