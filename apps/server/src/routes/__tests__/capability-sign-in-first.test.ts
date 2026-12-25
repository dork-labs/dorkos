/**
 * `http.signInFirst`: where the session gate asks for a credential, a caller signed in as nobody
 * gets the gate's own `401` on both doors, before any bar, its input or its handler.
 */
import { describe, expect, it } from 'vitest';
import type { MiddlewareHandler } from 'hono';
import { z } from 'zod';
import type { ApiEnv } from '../../http/api-chain.js';
import { authRequiredBody } from '../../services/core/auth/session-gate.js';
import { FROM_NETWORK, mountPieceHarness, probe } from './mount-piece-harness.js';

const serve = mountPieceHarness();
let ran = 0;
const run = () => {
  ran += 1;
  return { ok: true };
};
const Input = z.object({ need: z.string().optional() });
const asks = probe(
  'probe.asks',
  { method: 'get', path: '/api/probe-asks', signInFirst: true },
  run,
  Input
);
const plain = probe('probe.plain', { method: 'get', path: '/api/probe-plain' }, run, Input);
/** From the network, signed in as this account id (none, empty, or a real one). */
const signedInAs =
  (userId?: string): MiddlewareHandler<ApiEnv> =>
  async (c, next) => {
    await FROM_NETWORK(c, async () => {
      if (userId !== undefined) {
        c.set('user', { userId, credential: 'cookie', sessionId: 's', route: 'lan' });
      }
      await next();
    });
  };

describe('http.signInFirst', () => {
  it.each([
    ['nobody', undefined],
    ['an account with no id', ''],
  ])('asks %s to sign in on both doors, before the input is read', async (_who, userId) => {
    ran = 0;
    const { call, invoke } = serve([asks], { before: signedInAs(userId) });
    for (const res of [
      await call('get', '/api/probe-asks?need=a&need=b'),
      await invoke('probe.asks', { need: 5 }),
    ]) {
      expect([res.status, res.body]).toEqual([401, authRequiredBody()]);
    }
    expect(ran).toBe(0);
  });

  it('lets a signed-in account through, and the person at this computer', async () => {
    const away = serve([asks], { before: signedInAs('made-up-owner') });
    expect((await away.call('get', '/api/probe-asks')).status).toBe(200);
    const here = serve([asks]);
    expect((await here.call('get', '/api/probe-asks')).status).toBe(200);
    expect((await here.invoke('probe.asks')).status).toBe(200);
  });

  it('asks nothing for a surface that does not declare it', async () => {
    const { call } = serve([plain], { before: signedInAs(undefined) });
    expect((await call('get', '/api/probe-plain')).status).toBe(200);
  });
});
