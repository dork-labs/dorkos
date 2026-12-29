/**
 * `http.rateLimit`: a capability's own limit, one count per caller across its path and `/invoke`,
 * answered as the hand routes' limiter answered it, before any bar and before the input.
 */
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { Hono } from 'hono';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { problem } from '@dorkos/http-kit';
import type { ApiEnv } from '../../http/api-chain.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { createSharedRateBudget, honoRateLimit } from '../../http/rate-limiter.js';
import { setRateBudget } from '../capability-rate-limit.js';
import { mountPieceHarness, probe } from './mount-piece-harness.js';

const serve = mountPieceHarness();
const handTarget = swappableServer();
const detail = 'Too many tests. Wait a minute, then try again.';
const rateLimit = { windowMs: 60_000, limit: 2, headers: 'standard', detail } as const;
let ran = 0;
const run = () => ({ ran: (ran += 1) });
const limited = (id: 'probe.limited' | 'probe.other', extra = {}) =>
  probe(
    id,
    { method: 'post', path: `/api/${id.replace('.', '-')}`, rateLimit, ...extra },
    run,
    z.object({ n: z.number().optional() })
  );
const shown = (headers: Record<string, string>) =>
  Object.fromEntries(
    Object.entries(headers).filter(([name]) => /ratelimit|retry-after|content-type/.test(name))
  );

describe('http.rateLimit', () => {
  it('counts both doors as one, then refuses both without running anything', async () => {
    const { call, invoke } = serve([limited('probe.limited'), limited('probe.other')]);
    ran = 0;
    expect((await call('post', '/api/probe-limited')).status).toBe(200);
    // A call its input refuses counts too: the limit comes first.
    expect((await invoke('probe.limited', { n: 'x' })).status).toBe(400);
    for (const res of [
      await call('post', '/api/probe-limited'),
      await invoke('probe.limited'),
      await call('post', '/api/probe-limited').set('X-DorkOS-Agent', 'made-up-token'),
    ]) {
      expect([res.status, res.body.code, res.body.detail]).toEqual([429, 'rate_limited', detail]);
      expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
    }
    expect(ran).toBe(1);
    // Another capability with the same limit has its own count.
    expect((await call('post', '/api/probe-other')).status).toBe(200);
  });

  it('answers each request as the hand limiter did, headers and body', async () => {
    const hand = new Hono<ApiEnv>();
    hand.post(
      '/',
      honoRateLimit({
        ...rateLimit,
        message: {},
        onLimited: (c) => problem(c, 'rate_limited', { detail }),
      }),
      (c) => c.json({ ok: true })
    );
    const server = handTarget.mount(honoGroupListener([{ path: '/api/hand', routes: hand }]));
    const { call } = serve([limited('probe.limited')]);
    for (let i = 0; i < 3; i += 1) {
      const moved = await call('post', '/api/probe-limited');
      const by = await request(server).post('/api/hand');
      expect(moved.status).toBe(by.status);
      expect(shown(moved.headers)).toEqual(shown(by.headers));
      if (i === 2) expect(moved.body).toEqual(by.body);
    }
  });

  it('counts in the budget a hand route counts in, and gives a refused call back', async () => {
    const limiter = createSharedRateBudget({ windowMs: 60_000, limit: 2 });
    setRateBudget('admin', limiter);
    const hand = new Hono<ApiEnv>();
    const byHand = honoRateLimit({ ...rateLimit, message: {}, limiter });
    hand.post('/', byHand, (c) => c.json({ ok: true }));
    const server = handTarget.mount(honoGroupListener([{ path: '/api/hand', routes: hand }]));
    const { call, invoke } = serve([
      limited('probe.limited', {
        audience: 'person',
        rateLimit: { ...rateLimit, budget: 'admin' },
      }),
    ]);
    // An agent is refused however often it asks, and spends nothing on either door.
    for (let i = 0; i < 3; i += 1) {
      for (const ask of [call('post', '/api/probe-limited'), invoke('probe.limited')]) {
        expect((await ask.set('X-DorkOS-Agent', 'made-up-token')).status).toBe(403);
      }
    }
    expect((await call('post', '/api/probe-limited')).status).toBe(200);
    expect((await request(server).post('/api/hand')).status).toBe(200);
    // One call on each: the budget is spent for both.
    expect((await invoke('probe.limited')).status).toBe(429);
    expect((await request(server).post('/api/hand')).status).toBe(429);
  });

  it('refuses before a person-only bar says anything', async () => {
    const { call } = serve([limited('probe.limited', { audience: 'person' })]);
    const asAgent = () => call('post', '/api/probe-limited').set('X-DorkOS-Agent', 'made-up-token');
    expect((await asAgent()).status).toBe(403);
    expect((await asAgent()).status).toBe(403);
    expect((await asAgent()).status).toBe(429);
  });

  it.each([{}, { rateLimit: undefined, signInFirst: true }])(
    'refuses to build a mount that would read the body first, with %o',
    (extra) => {
      const early = limited('probe.limited', { bodyMustMatchPath: true, ...extra });
      expect(() => serve([early])).toThrow(/matches its body to the path/);
    }
  );

  it.each([
    ['no window', { windowMs: 0 }, /whole numbers above zero/],
    ['no calls', { limit: 0 }, /whole numbers above zero/],
    ['its own sentence', { detail: 'Slow down.' }, /closed list/],
    ['a budget of its own', { budget: 'made-up' }, /budget is on the closed list/],
  ])('refuses to build a mount for %s', (_what, extra, message) => {
    const bad = limited('probe.limited', { rateLimit: { ...rateLimit, ...extra } });
    expect(() => serve([bad])).toThrow(message);
  });
});
