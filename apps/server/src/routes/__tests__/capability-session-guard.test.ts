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
import { composeRegistry } from '../../services/core/capabilities/index.js';
import {
  initSessionVisibility,
  resetSessionVisibility,
} from '../../services/record/audit/session-visibility.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { guardSessionParam } from '../session-read-guard.js';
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

const hand = new Hono<ApiEnv>();
hand.use('/:id/*', guardSessionParam);
hand.post('/:id/canvas', (c) => c.json({ ran: 0 }));

const install = roomAuthorInstall(() => {
  const capabilities = [guarded, open];
  const registry = composeRegistry([{ name: 'probe', capabilities }], { logger: noopLogger });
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

/** The network may write to none of these made-up actions, so only a withheld chat answers it. */
const KINDS = CALLER_KINDS.filter((kind) => kind !== 'network');

describe('http.sessionReadGuard', () => {
  it.each(KINDS.flatMap((kind) => [PRIVATE, WORK, RESERVED].map((id) => ({ kind, id }))))(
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

  it('refuses to build a mount for a guarded action that holds its calls', () => {
    const held = { ...guarded, stepUpHold: { statement: () => ({}) } } as unknown as typeof guarded;
    const build = () =>
      createCapabilityHttpRoutes({ registry: () => undefined, capabilities: [held] });
    expect(build).toThrow(/holds no call/);
  });
});
