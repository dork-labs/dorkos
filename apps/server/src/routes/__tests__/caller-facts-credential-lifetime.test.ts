/**
 * `http.callerFacts: ['credentialLifetime']`: what a call opened ends with the credential that
 * opened it, a sign-in or an API key, exactly when the hand route's `registerWithSignIn` ends it.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Hono, type MiddlewareHandler } from 'hono';
import type { ApiEnv } from '../../http/api-chain.js';
import { registerWithSignIn } from '../../http/raw-node-stream.js';
import {
  closeForEveryProgram,
  closeForProgram,
} from '../../services/core/auth/programs/live-program-connections.js';
import {
  closeForSession,
  resetLiveConnectionsForTests,
} from '../../services/core/auth/sessions/live-connections.js';
import type { CapabilityDefinition } from '../../services/core/capabilities/capability-definition.js';
import { mountPieceHarness, probe } from './mount-piece-harness.js';

const serve = mountPieceHarness();
let closed: unknown[][] = [];
let untie: () => void = () => {};
beforeEach(() => (closed = []));
afterEach(() => {
  resetLiveConnectionsForTests();
  closeForEveryProgram();
});

const open: CapabilityDefinition = {
  ...probe(
    'probe.open',
    { method: 'post', path: '/api/probe-open', callerFacts: ['credentialLifetime'] },
    (_input, { request }) => {
      const lifetime = request!.callerFacts!.credentialLifetime!;
      untie = lifetime.closeWith((...told: unknown[]) => closed.push(told), 'terminal');
      return { tells: Object.keys(lifetime) };
    }
  ),
  // By id a key makes no change that names no answer for keys, so the made-up one only reads.
  tier: 'observe',
};
type User = NonNullable<ApiEnv['Variables']['user']>;
const as =
  (user: User | undefined): MiddlewareHandler<ApiEnv> =>
  async (c, next) => {
    if (user) c.set('user', user);
    await next();
  };
const COOKIE: User = { userId: 'owner', credential: 'cookie', sessionId: 's-1', route: 'local' };
const KEY: User = { userId: 'owner', credential: 'api-key', credentialId: 'k-1', reachedAll: true };

/** Open the same thing on a hand route, and count what each end closes there. */
async function byHand(user: User | undefined, end: () => number): Promise<number> {
  const hand = new Hono<ApiEnv>();
  hand.get('/', as(user), (c) => {
    registerWithSignIn(c, () => {}, 'terminal');
    return c.text('ok');
  });
  await hand.request('/');
  return end();
}

describe('http.callerFacts, a credential’s lifetime', () => {
  it.each([
    ['a sign-in', COOKIE, () => closeForSession('s-1'), 1],
    ['an API key', KEY, () => closeForProgram('k-1', 'ended'), 1],
    ['an API key with less reach', KEY, () => closeForProgram('k-1', 'changed'), 1],
    ['another sign-in', COOKIE, () => closeForSession('s-2'), 0],
    ['another key', KEY, () => closeForProgram('k-2', 'ended'), 0],
    [
      'a key with no id',
      { ...KEY, credentialId: undefined },
      () => closeForProgram('k-1', 'ended'),
      0,
    ],
    ['nobody', undefined, () => closeForSession('s-1') + closeForProgram('k-1', 'ended'), 0],
  ] as const)(
    '%s closes what the hand route would close, on both doors',
    async (_who, user, end, want) => {
      expect(await byHand(user, end)).toBe(want);
      const { call, invoke } = serve([open], { before: as(user) });
      for (const send of [() => call('post', '/api/probe-open'), () => invoke('probe.open')]) {
        closed = [];
        expect((await send()).body).toEqual({ tells: ['closeWith'] });
        expect(end()).toBe(want);
        // The handler is told that it ended, never which credential or why.
        expect(closed).toEqual(want ? [[]] : []);
        untie();
      }
    }
  );

  it('never closes what was untied', async () => {
    await serve([open], { before: as(KEY) })
      .call('post', '/api/probe-open')
      .expect(200);
    untie();
    untie();
    expect([closeForProgram('k-1', 'ended'), closed]).toEqual([0, []]);
  });
});
