import { describe, it, expect, afterEach, beforeAll, afterAll } from 'vitest';
import { Hono, type MiddlewareHandler } from 'hono';
import { createServer, request as httpRequest } from 'node:http';
import { honoListener } from '@dorkos/test-utils/listening-server';
import { once } from 'node:events';
import request from '@dorkos/test-utils/supertest';
import { buildAccountSignInLimiter, buildAuthRateLimiter } from '../auth-rate-limit.js';
import { env } from '../../env.js';
import type { RequestFactsEnv } from '../../http/request-facts.js';
import { markIngress } from '../../services/core/remote/ingress-mark.js';

/**
 * The limiter is configured with `max: 10` per window. Kept in sync with the
 * source constant so the tests document the shipped budget.
 */
const MAX_ATTEMPTS = 10;

/**
 * The limiter the single app delegates to, swapped per test by {@link makeApp}.
 * Each test still gets a FRESH limiter (its own in-memory store, so budgets
 * never bleed between tests) without a new listener.
 */
let currentLimiter: MiddlewareHandler<RequestFactsEnv> = (_c, next) => next();

/**
 * ONE listener for the whole file — zero port churn (DOR-465).
 *
 * Two things had to go, and the second is why one-listener-per-test was not
 * enough. Supertest handed a non-listening app opens a fresh ephemeral listener
 * per REQUEST (`if (!addr) this._server = app.listen(0)`) and closes it in the
 * response callback; this file makes ~130 requests. But Node 24's
 * `http.globalAgent` sets `keepAlive: true`, so superagent pools sockets keyed
 * by `host:port` — and an ephemeral port freed by a closing listener is
 * immediately reclaimable by the next `listen(0)`. A pooled socket for
 * `127.0.0.1:P` then gets handed to a request meant for the NEW server on P.
 * That surfaces two ways: `Error: Parse Error: Expected HTTP/, RTSP/ or ICE/`
 * when the peer is gone, and — worse because it is silent — a request routed to
 * a PREVIOUS test's server and its limiter, scoring a 200 where a 429 was due.
 * `closeAllConnections()` narrows that window but cannot close it; the agent can
 * hand out the entry before the RST lands.
 *
 * Binding once and never rebinding removes the mechanism instead of narrowing
 * it: no port is ever freed mid-file, so no pooled socket can be misrouted.
 */
const app = new Hono<RequestFactsEnv>();
app.use((c, next) => currentLimiter(c, next));
// Stand-ins for the Better Auth handler and a normal API route.
// A wrong password fails, as Better Auth answers it; anything else signs in.
app.post('/api/auth/sign-in/email', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { password?: string };
  return body.password === 'wrong' ? c.json({ code: 'INVALID' }, 401) : c.json({ ok: true }, 200);
});
app.post('/api/auth/sign-up/email', (c) => c.json({ ok: true }, 200));
app.get('/api/auth/get-session', (c) => c.json({ session: null }, 200));
// A future OAuth-initiation endpoint (invites/OAuth spec) — a redirect
// handshake, not a password guess. Must never be throttled.
app.post('/api/auth/sign-in/social', (c) => c.json({ url: 'https://x' }, 200));
app.post('/api/sessions', (c) => c.json({ ok: true }, 200));

const server = createServer(honoListener(app));

beforeAll(async () => {
  server.listen(0);
  await once(server, 'listening');
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

/**
 * Install a FRESH limiter for the current test and return the shared server.
 * Mirrors the real wiring (`http/better-auth.ts`): chain-wide limiter, then
 * handlers.
 *
 * @param maxAttempts - Optional override for the per-window budget (defaults to
 *   the limiter's own default of 10), used to exercise the env-override path.
 */
function makeApp(maxAttempts?: number): typeof server {
  currentLimiter = buildAuthRateLimiter({ maxAttempts });
  return server;
}

describe('buildAuthRateLimiter', () => {
  it('allows sign-in attempts up to the limit, then returns a clean 429', async () => {
    const app = makeApp();

    for (let i = 0; i < MAX_ATTEMPTS; i++) {
      const res = await request(app).post('/api/auth/sign-in/email').send({ email: 'a@b.c' });
      expect(res.status).toBe(200);
    }

    const blocked = await request(app).post('/api/auth/sign-in/email').send({ email: 'a@b.c' });
    expect(blocked.status).toBe(429);
    expect(blocked.body).toMatchObject({ code: 'rate_limited' });
  });

  // Spec `audit-trail` PR2: a refused attempt never reaches Better Auth, so
  // this is the only place it can be recorded.
  it('records a refused attempt in the audit log, naming nobody', async () => {
    const { createTestDb } = await import('@dorkos/test-utils/db');
    const { auditEvents } = await import('@dorkos/db');
    const { AuditLog } = await import('../../services/record/audit/audit-log.js');
    const { AccountIds } = await import('../../services/record/audit/account-ids.js');
    const { initAuditTrail, resetAuditTrail } =
      await import('../../services/record/audit/audit-trail.js');
    const db = createTestDb();
    initAuditTrail({
      log: new AuditLog(db),
      accounts: new AccountIds({ db, installId: 'inst-1', readOwnerAccount: () => null }),
    });
    try {
      const app = makeApp();
      for (let i = 0; i < MAX_ATTEMPTS; i++) {
        await request(app).post('/api/auth/sign-in/email').send({ email: 'a@b.c' });
      }
      expect(db.select().from(auditEvents).all()).toEqual([]);
      const blocked = await request(app).post('/api/auth/sign-in/email').send({ email: 'a@b.c' });
      expect(blocked.status).toBe(429);
      expect(blocked.body).toMatchObject({ code: 'rate_limited' });
      expect(db.select().from(auditEvents).all()).toMatchObject([
        {
          action: 'auth.sign_in_rate_limited',
          actorId: 'unidentified',
          outcome: 'refused',
          visibility: 'admins',
        },
      ]);
    } finally {
      resetAuditTrail();
    }
  });

  it('lets a legitimate user retry a fat-fingered password well under the limit', async () => {
    const app = makeApp();

    // A handful of failed attempts (what a real mistyped-password retry looks
    // like) must all pass through — the limiter never locks out normal use.
    for (let i = 0; i < 4; i++) {
      const res = await request(app).post('/api/auth/sign-in/email').send({ email: 'a@b.c' });
      expect(res.status).toBe(200);
    }
  });

  it('also throttles sign-up POSTs (credential probing)', async () => {
    const app = makeApp();

    // Assert every request in the loop, not just the one after it: an unchecked
    // 429 mid-loop (or a request that reached a DIFFERENT test's limiter) would
    // otherwise be invisible and leave the final assertion passing by luck.
    for (let i = 0; i < MAX_ATTEMPTS; i++) {
      const res = await request(app).post('/api/auth/sign-up/email').send({ email: 'a@b.c' });
      expect(res.status, `sign-up attempt ${i + 1} of ${MAX_ATTEMPTS} must be within budget`).toBe(
        200
      );
    }
    const blocked = await request(app).post('/api/auth/sign-up/email').send({ email: 'a@b.c' });
    expect(blocked.status).toBe(429);
  });

  it('never throttles benign session-check GETs', async () => {
    const app = makeApp();

    // Far more than the limit: GETs are skipped, so none consume the budget.
    for (let i = 0; i < MAX_ATTEMPTS * 3; i++) {
      const res = await request(app).get('/api/auth/get-session');
      expect(res.status).toBe(200);
    }
  });

  it('does not throttle non-password auth POSTs like sign-in/social (OAuth initiation)', async () => {
    const app = makeApp();

    // Only /sign-in/email and /sign-up/email are password endpoints; a future
    // OAuth handshake at /sign-in/social must keep its full budget.
    for (let i = 0; i < MAX_ATTEMPTS * 3; i++) {
      const res = await request(app).post('/api/auth/sign-in/social').send({ provider: 'github' });
      expect(res.status).toBe(200);
    }
  });

  it('does not cover non-auth routes', async () => {
    const app = makeApp();

    for (let i = 0; i < MAX_ATTEMPTS * 3; i++) {
      const res = await request(app).post('/api/sessions').send({});
      expect(res.status).toBe(200);
    }
  });

  it('respects a maxAttempts override (the DORKOS_AUTH_SIGNIN_RATE_LIMIT knob)', async () => {
    // A locked-out owner (or dev/QA loop) can relax or tighten the budget via
    // env without a restart. Here a tighter cap of 2 blocks on the 3rd attempt.
    const app = makeApp(2);

    for (let i = 0; i < 2; i++) {
      const res = await request(app).post('/api/auth/sign-in/email').send({ email: 'a@b.c' });
      expect(res.status).toBe(200);
    }
    const blocked = await request(app).post('/api/auth/sign-in/email').send({ email: 'a@b.c' });
    expect(blocked.status).toBe(429);
  });

  /**
   * The bug this limiter existed to have, and did not survive (DOR-1711).
   *
   * These tests used to assert the opposite of the first case below: that
   * rotating `X-Forwarded-For` put a caller in a different bucket. It did — the
   * limiter inherited `req.ip`, `app.ts` sets `trust proxy, 1`, and on a direct
   * connection the "first proxy" is the caller. Read as a security property that
   * is "a password guesser gets a fresh budget for every value it invents",
   * which is no brake at all on the one surface where a brake is the whole
   * point. What looked like a passing test for per-client buckets was a passing
   * test for the bypass.
   *
   * The limiter now runs on the Hono chain, whose request facts still compute
   * Express's `trust proxy, 1` address (`forwardedAddress` in
   * `http/request-facts.ts`), so these still prove the limiter does not key on
   * it rather than proving nothing computes it.
   */
  describe('bucket keys (DOR-1711)', () => {
    const mutableEnv = env as { DORKOS_TRUST_PROXY: boolean };

    afterEach(() => {
      mutableEnv.DORKOS_TRUST_PROXY = false;
    });

    it('does NOT hand a rotating X-Forwarded-For a fresh budget', async () => {
      const app = makeApp();

      for (let i = 0; i < MAX_ATTEMPTS; i++) {
        const res = await request(app)
          .post('/api/auth/sign-in/email')
          .set('X-Forwarded-For', `203.0.113.${i + 1}`)
          .send({ email: 'a@b.c' });
        expect(res.status, `attempt ${i + 1} of ${MAX_ATTEMPTS} must be within budget`).toBe(200);
      }

      // A brand-new spoofed value, and the budget is still spent: every one of
      // these requests came from the same socket, which is the key.
      const blocked = await request(app)
        .post('/api/auth/sign-in/email')
        .set('X-Forwarded-For', '198.51.100.77')
        .send({ email: 'a@b.c' });
      expect(blocked.status).toBe(429);
    });

    it('keys on the forwarded client IP when DORKOS_TRUST_PROXY says a proxy is in front', async () => {
      mutableEnv.DORKOS_TRUST_PROXY = true;
      const app = makeApp();

      for (let i = 0; i < MAX_ATTEMPTS; i++) {
        const res = await request(app)
          .post('/api/auth/sign-in/email')
          .set('X-Forwarded-For', '203.0.113.1')
          .send({ email: 'a@b.c' });
        expect(res.status, `attempt ${i + 1} of ${MAX_ATTEMPTS} must be within budget`).toBe(200);
      }
      const blocked = await request(app)
        .post('/api/auth/sign-in/email')
        .set('X-Forwarded-For', '203.0.113.1')
        .send({ email: 'a@b.c' });
      expect(blocked.status).toBe(429);

      // A different client behind that proxy still has its full budget — which
      // is the whole point of turning the flag on, and the whole risk of it.
      const other = await request(app)
        .post('/api/auth/sign-in/email')
        .set('X-Forwarded-For', '203.0.113.2')
        .send({ email: 'a@b.c' });
      expect(other.status).toBe(200);
    });

    // DOR-4227: the own tunnel and managed access forward from loopback, so keyed by peer every
    // caller through them shared one bucket, and a stranger's failures locked the owner out.
    // ngrok's edge appends the address it saw to `X-Forwarded-For` (made-up ones here).
    describe.each(['own-tunnel', 'managed'] as const)('through %s', (ingress) => {
      /** The limiter behind the listener that marks `ingress`, as that listener does. */
      function viaIngress(): typeof server {
        const limiter = buildAuthRateLimiter();
        currentLimiter = (c, next) => {
          markIngress(c.env.incoming, ingress);
          return limiter(c, next);
        };
        return server;
      }

      it('a stranger’s failed sign-ins never refuse the owner’s from another source', async () => {
        const app = viaIngress();
        for (let i = 0; i < MAX_ATTEMPTS; i++) {
          const res = await request(app)
            .post('/api/auth/sign-in/email')
            .set('X-Forwarded-For', '198.51.100.66')
            .send({ email: 'a@b.c', password: 'wrong' });
          expect(res.status).toBe(401);
        }
        const owner = await request(app)
          .post('/api/auth/sign-in/email')
          .set('X-Forwarded-For', '203.0.113.20')
          .send({ email: 'a@b.c', password: 'right' });
        expect(owner.status).toBe(200);
      });

      it('still refuses the stranger, whatever it writes left of the edge’s entry', async () => {
        const app = viaIngress();
        for (let i = 0; i < MAX_ATTEMPTS; i++) {
          await request(app)
            .post('/api/auth/sign-in/email')
            .set('X-Forwarded-For', `192.0.2.${i}, 198.51.100.66`)
            .send({ email: 'a@b.c', password: 'wrong' });
        }
        const blocked = await request(app)
          .post('/api/auth/sign-in/email')
          .set('X-Forwarded-For', '192.0.2.99, 198.51.100.66')
          .send({ email: 'a@b.c', password: 'right' });
        expect(blocked.status).toBe(429);
      });
    });

    it('keeps the network keyed by the socket peer, whatever X-Forwarded-For says', async () => {
      const limiter = buildAuthRateLimiter();
      currentLimiter = (c, next) => {
        markIngress(c.env.incoming, 'lan');
        return limiter(c, next);
      };
      for (let i = 0; i < MAX_ATTEMPTS; i++) {
        await request(server)
          .post('/api/auth/sign-in/email')
          .set('X-Forwarded-For', `203.0.113.${i + 1}`)
          .send({ email: 'a@b.c' });
      }
      const blocked = await request(server)
        .post('/api/auth/sign-in/email')
        .set('X-Forwarded-For', '198.51.100.77')
        .send({ email: 'a@b.c' });
      expect(blocked.status).toBe(429);
    });

    it('reads the flag per request, so it cannot be captured at mount time', async () => {
      // The limiter is built once at boot in `app.ts`. A posture resolved there
      // would be the posture forever, which is how a flag ends up meaning
      // nothing after the first restart of a long-lived process.
      const app = makeApp();

      const direct = await request(app)
        .post('/api/auth/sign-in/email')
        .set('X-Forwarded-For', '203.0.113.9')
        .send({ email: 'a@b.c' });
      expect(direct.status).toBe(200);

      mutableEnv.DORKOS_TRUST_PROXY = true;
      // Same limiter, same store: the socket bucket has one attempt in it and
      // `203.0.113.9` has none, so this must be a fresh budget.
      for (let i = 0; i < MAX_ATTEMPTS; i++) {
        const res = await request(app)
          .post('/api/auth/sign-in/email')
          .set('X-Forwarded-For', '203.0.113.9')
          .send({ email: 'a@b.c' });
        expect(res.status, `attempt ${i + 1} of ${MAX_ATTEMPTS} must be within budget`).toBe(200);
      }
    });
  });
});

describe('buildAccountSignInLimiter (DOR-3172)', () => {
  const failures = 3;
  /** A sign-in from another device: a `Host` that is not this computer. */
  const signIn = (email: string, password: string, host = 'box.ngrok.app') =>
    request(server).post('/api/auth/sign-in/email').set('Host', host).send({ email, password });

  it('refuses an account after its failures fill the window, from any address', async () => {
    currentLimiter = buildAccountSignInLimiter({ maxFailures: failures });
    for (let i = 0; i < failures; i++) {
      expect((await signIn('owner@dork.test', 'wrong')).status).toBe(401);
    }
    // Spelled differently, the same account: still refused, right password or not.
    const blocked = await signIn('  Owner@Dork.Test ', 'right');
    expect(blocked.status).toBe(429);
    expect(blocked.body).toMatchObject({ code: 'rate_limited' });
    // Another account is untouched.
    expect((await signIn('someone@dork.test', 'right')).status).toBe(200);
  });

  it('gives a sign-in that works its count back, so only failures add up', async () => {
    currentLimiter = buildAccountSignInLimiter({ maxFailures: failures });
    for (let i = 0; i < failures * 3; i++) {
      expect((await signIn('owner@dork.test', 'right')).status).toBe(200);
    }
    for (let i = 0; i < failures - 1; i++) {
      expect((await signIn('owner@dork.test', 'wrong')).status).toBe(401);
    }
    expect((await signIn('owner@dork.test', 'right')).status).toBe(200);
  });

  it('passes a body that names no account straight through', async () => {
    currentLimiter = buildAccountSignInLimiter({ maxFailures: 1 });
    for (let i = 0; i < 3; i++) {
      const res = await request(server)
        .post('/api/auth/sign-in/email')
        .set('Host', 'box.ngrok.app')
        .send({ password: 'wrong' });
      expect(res.status).toBe(401);
    }
  });

  it('never counts or refuses a sign-in at this computer, so the owner cannot be locked out', async () => {
    currentLimiter = buildAccountSignInLimiter({ maxFailures: failures });
    for (let i = 0; i < failures; i++) {
      expect((await signIn('owner@dork.test', 'wrong')).status).toBe(401);
    }
    expect((await signIn('owner@dork.test', 'right')).status).toBe(429);
    for (let i = 0; i < failures * 2; i++) {
      expect((await signIn('owner@dork.test', 'wrong', 'localhost')).status).toBe(401);
    }
    expect((await signIn('owner@dork.test', 'right', 'localhost')).status).toBe(200);
  });

  it('answers byte for byte as the per-address limit does, so it names no account', async () => {
    currentLimiter = buildAuthRateLimiter({ maxAttempts: 1 });
    await request(server).post('/api/auth/sign-in/email').send({ email: 'x@dork.test' });
    const byAddress = await request(server)
      .post('/api/auth/sign-in/email')
      .send({ email: 'x@dork.test' });
    currentLimiter = buildAccountSignInLimiter({ maxFailures: 1 });
    await signIn('owner@dork.test', 'wrong');
    const byAccount = await signIn('owner@dork.test', 'wrong');
    expect(byAddress.status).toBe(429);
    expect(byAccount.status).toBe(429);
    expect(byAccount.text).toBe(byAddress.text);
    expect(byAccount.headers['content-type']).toBe(byAddress.headers['content-type']);
    // An account that does not exist is counted the same way.
    await signIn('nobody@dork.test', 'wrong');
    expect((await signIn('nobody@dork.test', 'wrong')).text).toBe(byAddress.text);
  });

  it('reads no more than 8 KB of a body that names no length', async () => {
    currentLimiter = buildAccountSignInLimiter({ maxFailures: 1 });
    /** POST a chunked body (no content-length), in two writes. */
    const chunked = (body: object): Promise<number> =>
      new Promise((resolve, reject) => {
        const { port } = server.address() as { port: number };
        const req = httpRequest(
          {
            host: '127.0.0.1',
            port,
            method: 'POST',
            path: '/api/auth/sign-in/email',
            headers: { host: 'box.ngrok.app', 'content-type': 'application/json' },
          },
          (res) => {
            res.resume();
            res.on('end', () => resolve(res.statusCode ?? 0));
          }
        );
        req.on('error', reject);
        const text = JSON.stringify(body);
        req.write(text.slice(0, 10));
        req.end(text.slice(10));
      });
    // An account behind 9 KB of padding is never read, so never counted.
    const padded = { pad: 'x'.repeat(9 * 1024), email: 'owner@dork.test', password: 'wrong' };
    for (let i = 0; i < 3; i++) expect(await chunked(padded)).toBe(401);
    // A small chunked body is still read and counted.
    const small = { email: 'small@dork.test', password: 'wrong' };
    expect(await chunked(small)).toBe(401);
    expect(await chunked(small)).toBe(429);
  });
});
