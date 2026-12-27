/**
 * `http.callerFacts: ['signInLifetime']`: what a call opened ends with the sign-in that opened it,
 * exactly when a stream it opened would end.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import type { MiddlewareHandler } from 'hono';
import type { ApiEnv } from '../../http/api-chain.js';
import { registerWithCredential } from '../../services/core/auth/programs/live-program-connections.js';
import {
  closeForSession,
  resetLiveConnectionsForTests,
} from '../../services/core/auth/sessions/live-connections.js';
import type { CapabilityDefinition } from '../../services/core/capabilities/index.js';
import { mountPieceHarness, probe } from './mount-piece-harness.js';

const serve = mountPieceHarness();
afterEach(() => resetLiveConnectionsForTests());

let closed = 0;
let untie: () => void = () => {};
const open: CapabilityDefinition = {
  ...probe(
    'probe.open',
    { method: 'post', path: '/api/probe-open', callerFacts: ['signInLifetime'] },
    (_input, { request }) => {
      const lifetime = request!.callerFacts!.signInLifetime!;
      untie = lifetime.closeWith(() => (closed += 1), 'terminal');
      return { tells: Object.keys(lifetime) };
    }
  ),
  // It changes nothing, so a key's level never decides what is compared.
  tier: 'observe',
};
type User = NonNullable<ApiEnv['Variables']['user']>;
const as =
  (user: User): MiddlewareHandler<ApiEnv> =>
  async (c, next) => {
    c.set('user', user);
    await next();
  };
const COOKIE: User = { userId: 'owner', credential: 'cookie', sessionId: 's-1', route: 'local' };

describe('http.callerFacts, a sign-in’s lifetime', () => {
  it('closes with the session that opened it, on both doors, and tells the handler no id', async () => {
    const { call, invoke } = serve([open], { before: as(COOKIE) });
    for (const send of [() => call('post', '/api/probe-open'), () => invoke('probe.open')]) {
      closed = 0;
      expect((await send()).body).toEqual({ tells: ['closeWith'] });
      expect(closeForSession('another')).toBe(0);
      expect(closeForSession('s-1')).toBe(1);
      expect(closed).toBe(1);
    }
  });

  it('never closes what was untied', async () => {
    closed = 0;
    await serve([open], { before: as(COOKIE) })
      .call('post', '/api/probe-open')
      .expect(200);
    untie();
    untie();
    expect([closeForSession('s-1'), closed]).toEqual([0, 0]);
  });

  it.each([
    ['a key that names a session', { ...COOKIE, credential: 'api-key' } as User],
    ['a cookie with no session', { ...COOKIE, sessionId: undefined } as unknown as User],
  ])('ties nothing for %s, as a stream ties nothing', async (_who, user) => {
    closed = 0;
    await serve([open], { before: as(user) })
      .call('post', '/api/probe-open')
      .expect(200);
    const hand = new Hono<ApiEnv>();
    hand.get('/', as(user), (c) => {
      registerWithCredential(c.var.user, () => (closed += 1), 'terminal');
      return c.text('ok');
    });
    await hand.request('/');
    expect([closeForSession('s-1'), closed]).toEqual([0, 0]);
  });
});
