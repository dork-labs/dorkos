/**
 * `http.sessionReadGuard`: a chat the caller may not read answers the chat routes' own `404`
 * before anything else is asked, on both doors, as `guardSessionParam` answered it by hand.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { z } from 'zod';
import { noopLogger } from '@dorkos/shared/logger';
import type { HttpSurface } from '@dorkos/shared/capabilities';
import type { ApiEnv } from '../../http/api-chain.js';
import {
  composeRegistry,
  type CapabilityDefinition,
} from '../../services/core/capabilities/index.js';
import {
  initSessionVisibility,
  resetSessionVisibility,
} from '../../services/record/audit/session-visibility.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { guardSessionParam } from '../session-read-guard.js';
import { frontDoorStepUpHarness } from './front-door-step-up-harness.js';
import { probe } from './mount-piece-harness.js';
import { CALLER_KINDS, roomAuthorInstall, type CallerKind } from './room-author-harness.js';

const PRIVATE = '00000000-0000-4000-8000-0000000000a1';
const WORK = '00000000-0000-4000-8000-0000000000b2';
const RESERVED = '00000000-0000-4000-8000-0000000000c3';

let ran = 0;
const run = () => ({ ran: (ran += 1) });
const surface: HttpSurface = {
  method: 'post',
  path: '/api/probe-chats/{chat}/canvas',
  params: { chat: 'sessionId' },
  roomCaller: 'after-input',
  roomCallerDoor: 'session-canvas',
  sessionReadGuard: 'sessionId',
};
const Input = z.object({ sessionId: z.string().trim(), title: z.string() });
const guarded = probe('probe.guarded', surface, run, Input);
const open = probe(
  'probe.open',
  { ...surface, path: '/api/probe-open/{chat}/canvas', sessionReadGuard: undefined },
  run,
  Input
);

/** The same guard, on an action that takes one call a minute. */
const limited = probe(
  'probe.limited',
  {
    ...surface,
    path: '/api/probe-limited/{chat}/canvas',
    rateLimit: {
      windowMs: 60_000,
      limit: 1,
      headers: 'standard',
      detail: 'Too many tests. Wait a minute, then try again.',
    },
  },
  run,
  Input
);

const hand = new Hono<ApiEnv>();
hand.use('/:id/*', guardSessionParam);
hand.post('/:id/canvas', (c) => c.json({ ran: 0 }));

let registry: ReturnType<typeof composeRegistry>;
const install = roomAuthorInstall(() => {
  const capabilities = [guarded, open, limited];
  registry = composeRegistry([{ name: 'probe', capabilities }], { logger: noopLogger });
  return [
    { path: '/', routes: createCapabilityHttpRoutes({ registry: () => registry, capabilities }) },
    { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry) },
    { path: '/api/hand', routes: hand },
  ];
});
const byPath = (kind: CallerKind, id: string, body: object = { title: 'x' }) =>
  install.as(kind, 'post', `/api/probe-chats/${id}/canvas`).send(body);
const byId = (kind: CallerKind, input: object, name = 'probe.guarded') =>
  install.as(kind, 'post', `/api/capabilities/${name}/invoke`).send(input);

beforeEach(() => {
  ran = 0;
  initSessionVisibility(
    (ids) => new Map(ids.map((id) => [id, id === WORK ? 'space' : 'participants'] as const)),
    (ids) => new Set(ids.filter((id) => id === RESERVED))
  );
});
afterEach(() => resetSessionVisibility());

describe('http.sessionReadGuard', () => {
  it.each(CALLER_KINDS.flatMap((kind) => [PRIVATE, WORK, RESERVED].map((id) => ({ kind, id }))))(
    '$kind, chat $id: withheld exactly when the hand guard withholds it',
    async ({ kind, id }) => {
      const want = await install.as(kind, 'post', `/api/hand/${id}/canvas`).send({});
      for (const res of [await byPath(kind, id), await byId(kind, { sessionId: id, title: 'x' })]) {
        expect(res.body.code === 'session_not_found').toBe(want.status === 404);
        if (want.status === 404) expect([res.status, res.body]).toEqual([404, want.body]);
      }
      if (want.status === 404) expect(ran).toBe(0);
    }
  );

  it('withholds a chat still being set up from the owner too, and no other chat', async () => {
    const statuses = [];
    for (const id of [RESERVED, PRIVATE, WORK]) {
      statuses.push((await byPath('person, login on', id)).status);
      statuses.push((await byId('person, login on', { sessionId: id, title: 'x' })).status);
    }
    expect(statuses).toEqual([404, 404, 200, 200, 200, 200]);
  });

  it('answers an agent before its input is read, whatever shape the body has', async () => {
    for (const body of [{}, [1], { sessionId: WORK }]) {
      expect((await byPath('verified agent', PRIVATE, body)).status).toBe(404);
    }
    // The person's own bad input is still refused, and a chat id that is not one passes on.
    expect((await byPath('person, login off', PRIVATE, {})).status).toBe(400);
    expect((await byPath('verified agent', 'not-a-chat', {})).status).toBe(400);
    expect(ran).toBe(0);
  });

  it('asks about the chat the schema reads, not only the one that was sent', async () => {
    const res = await byId('verified agent', { sessionId: ` ${PRIVATE} `, title: 'x' });
    expect([res.status, res.body.code, ran]).toEqual([404, 'session_not_found', 0]);
  });

  it('answers a withheld chat before the rate limit, and counts none of those calls', async () => {
    const send = (id: string) =>
      byId('verified agent', { sessionId: id, title: 'x' }, 'probe.limited');
    expect([(await send(PRIVATE)).status, (await send(PRIVATE)).status]).toEqual([404, 404]);
    expect([(await send(WORK)).status, (await send(WORK)).status]).toEqual([200, 429]);
    expect((await send(PRIVATE)).status).toBe(404);
  });

  it('runs nothing for a call no HTTP door guarded, whatever pass it claims', async () => {
    const roomCallerPass = { fact: { author: { id: 'a', kind: 'human' } } };
    for (const context of [{}, { mcpServer: 'external' }, { roomCallerPass }]) {
      await expect(
        registry.invoke('probe.guarded', { sessionId: WORK, title: 'x' }, context as never)
      ).rejects.toMatchObject({ payload: { code: 'NOT_ON_THIS_SURFACE' } });
    }
    expect(ran).toBe(0);
    await registry.invoke('probe.open', { sessionId: WORK, title: 'x' });
    expect(ran).toBe(1);
  });

  it('withholds nothing where it is not declared', async () => {
    const res = await byId('verified agent', { sessionId: PRIVATE, title: 'x' }, 'probe.open');
    expect([res.status, ran]).toEqual([200, 1]);
  });

  it.each<[string, Partial<HttpSurface>, RegExp]>([
    ['a field the path does not fill', { sessionReadGuard: 'title' }, /path fills that field/],
    ['a body matched to its path first', { bodyMustMatchPath: true }, /chat guard/],
    ['no room caller', { roomCaller: undefined, roomCallerDoor: undefined }, /asks for the caller/],
  ])('refuses to build a mount with %s', (_what, extra, message) => {
    const bad = probe('probe.bad', { ...surface, ...extra }, run, Input);
    const build = () =>
      createCapabilityHttpRoutes({ registry: () => undefined, capabilities: [bad] });
    expect(build).toThrow(message);
  });
});

describe('http.sessionReadGuard on an action that holds its calls', () => {
  const Held = z.object({ sessionId: z.string(), title: z.string() });
  const capability = {
    ...probe(
      'probe.held',
      {
        ...surface,
        path: '/api/probe-held/{chat}/canvas',
        stepUp: { kind: 'setting', subject: 'which code runs here' },
      },
      run,
      Held
    ),
    stepUpHold: {
      action: 'marketplace.install' as const,
      statement: () => ({ target: 'made-up', input: {}, reason: 'Change a made-up thing.' }),
    },
  } as CapabilityDefinition;
  const held = composeRegistry([{ name: 'probe', capabilities: [capability] }], {
    logger: noopLogger,
  });
  const owner = frontDoorStepUpHarness(() => [
    {
      path: '/',
      routes: createCapabilityHttpRoutes({ registry: () => held, capabilities: [capability] }),
    },
    { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(held) },
  ]);
  const DOORS = [
    ['its own path', `/api/probe-held/${WORK}/canvas`, { title: 'x' }],
    ['/invoke', '/api/capabilities/probe.held/invoke', { sessionId: WORK, title: 'x' }],
  ] as const;

  it.each(DOORS)('holds the call, then runs it once confirmed, on %s', async (_door, url, body) => {
    const asked = await owner.call('post', url).send(body);
    expect([asked.status, ran]).toEqual([428, 0]);
    expect((await owner.confirm(asked.body.heldActionId)).status).toBe(200);
    expect(ran).toBe(1);
  });

  it.each(DOORS)(
    'runs nothing when the confirming person may no longer read the chat, on %s',
    async (_door, url, body) => {
      const asked = await owner.call('post', url).send(body);
      expect(asked.status).toBe(428);
      initSessionVisibility(
        () => new Map(),
        (ids) => new Set(ids)
      );
      const confirmed = await owner.confirm(asked.body.heldActionId);
      expect(confirmed.body.result).toMatchObject({ status: 404, code: 'session_not_found' });
      expect(ran).toBe(0);
    }
  );
});
