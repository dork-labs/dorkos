/**
 * @vitest-environment node
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import { eq } from 'drizzle-orm';
import os from 'node:os';
import path from 'node:path';
import type { RequestListener } from 'node:http';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { createDb, runMigrations, user, session, type Db } from '@dorkos/db';
import { getAuth, initAuth, verifyRequestAuth } from '../index.js';
import { endRestartWindowForTests } from '../sessions/live-connections.js';
import { createApiApp } from '../../../../http/api-chain.js';
import { mountBetterAuth } from '../../../../http/better-auth.js';
import { frontDoorListener } from '../../../../http/front-door.js';
import { MainRequestAdmission } from '../../lifecycle/main-request-admission.js';
import { configManager, initConfigManager } from '../../config-manager.js';
import { env } from '../../../../env.js';
import { LOWEST_LEVEL } from '../../../../lib/program-reach/program-reach.js';
import { requestFactsFor } from '../../../../http/__tests__/described-request.js';

const fixtureTarget = swappableServer();
const fixtureServer = fixtureTarget.server;
const writes = vi.fn();

/**
 * The real chain (`http/api-chain.ts`) with Better Auth mounted before body
 * parsing, as `http/hono-api.ts` mounts it, and a handful of stub routes
 * standing in for the real API surface, `/mcp`, and the app. The stub
 * `/api/sessions` route echoes the caller's `user` so tests can assert the
 * gate attaches the resolved identity.
 */
function buildApp(): RequestListener {
  const app = createApiApp({
    admission: new MainRequestAdmission(),
    beforeBodyParsing: (early) => mountBetterAuth(early, { auth: getAuth()!, maxAttempts: 1000 }),
  });
  // Gated API route (echoes the attached identity).
  app.get('/api/sessions', (c) => c.json({ ok: true, user: c.get('user') ?? null }));
  app.post('/api/sessions', (c) => {
    writes(c.req.path);
    return c.json({ changed: true, user: c.get('user') ?? null });
  });
  // Exempt: health probe.
  app.get('/api/health', (c) => c.json({ status: 'ok' }));
  // Gated despite the /api/health prefix: the deep report is operator-only.
  app.get('/api/health/deep', (c) => c.json({ checks: [] }));
  // Gated: stands in for the `/mcp` mount.
  app.get('/mcp', (c) => c.json({ ok: true }));
  // A write outside /api must still pass the app-wide Origin check. This spy
  // stands in for the MCP side effect; the real chain and credential gate run.
  app.post('/mcp', (c) => {
    writes(c.req.path);
    return c.json({ changed: true, user: c.get('user') ?? null });
  });
  // Gated with no carve-out of its own: the diagnostic read surface is always
  // mounted, so the gate is the only thing standing between it and an
  // unauthenticated caller. It is registered with a trailing wildcard the way a
  // group mount matches, so the spelling variants that once slipped past the
  // health carve-out can be asked of it too.
  app.get('/api/debug/*', (c) => c.json({ claims: [] }));
  // Stands in for every `/api/extensions` route, the video link among them (DOR-4321).
  app.all('/api/extensions/*', (c) => c.json({ reached: true }));
  // Non-API path (the app): must never be gated.
  app.get('/', (c) => c.json({ spa: true }));
  return frontDoorListener(app);
}

// Emails are assembled from parts so the source never contains a literal address.
const DOMAIN = 'dork.test';
const OWNER_EMAIL = 'owner' + '@' + DOMAIN;
const OWNER_PASSWORD = 'correct-horse-battery-staple';
const OWNER_NAME = 'Owner';
const ORIGIN = `http://localhost:${env.DORKOS_PORT}`;
/** A key with no level set, as the gate names it. */
const KEY_USER = { credential: 'api-key', levelThen: LOWEST_LEVEL };
/** The peer and listener of a request made at this computer. */
const AT_THIS_COMPUTER = { peerAddress: '127.0.0.1', ingress: 'direct' } as const;

/** Flip the runtime `auth.enabled` flag the gate reads per request. */
function setAuthEnabled(enabled: boolean): void {
  configManager.set('auth', { enabled });
}

describe('the session gate — /api/* and /mcp credential gate (integration)', () => {
  let tmpDir: string;
  let db: Db;
  let app: RequestListener;
  let ownerId: string;
  let cookies: string[];
  let apiKey: string;
  let apiKeyId: string;

  beforeAll(async () => {
    // These tests are about the cookie cache, which a just-started server skips.
    endRestartWindowForTests();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-gate-'));
    initConfigManager(tmpDir);
    db = createDb(path.join(tmpDir, 'gate-test.db'));
    runMigrations(db);
    const auth = initAuth(db, tmpDir);
    app = buildApp();

    // Create the owner and capture a real session cookie.
    fixtureTarget.mount(app);
    const signUp = await request(fixtureServer)
      .post('/api/auth/sign-up/email')
      .set('Origin', ORIGIN)
      .send({ email: OWNER_EMAIL, password: OWNER_PASSWORD, name: OWNER_NAME });
    expect(signUp.status).toBe(200);

    const signIn = await request(fixtureServer)
      .post('/api/auth/sign-in/email')
      .set('Origin', ORIGIN)
      .send({ email: OWNER_EMAIL, password: OWNER_PASSWORD });
    expect(signIn.status).toBe(200);
    cookies = signIn.headers['set-cookie'] as unknown as string[];

    ownerId = db.select().from(user).get()!.id;

    // A per-user API key for the owner (plaintext value is returned once).
    const created = await auth.api.createApiKey({
      body: { userId: ownerId, name: 'gate-test-key' },
    });
    apiKey = created.key;
    apiKeyId = created.id;
  });

  afterEach(() => {
    // Default each test back to disabled so an accidental leak is obvious.
    setAuthEnabled(false);
    writes.mockClear();
  });

  afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it.each([false, true])(
    'refuses other-port writes with a real cookie, inside and outside /api, login=%s (DOR-4134)',
    async (enabled) => {
      setAuthEnabled(enabled);
      const cookie = cookies.map((value) => value.split(';')[0]).join('; ');
      for (const route of ['/api/sessions', '/mcp']) {
        writes.mockClear();
        // Same cookie and host, same write: the page's Origin is the only change.
        const control = await request(fixtureServer)
          .post(route)
          .set('Host', `localhost:${env.DORKOS_PORT}`)
          .set('Origin', ORIGIN)
          .set('Cookie', cookie)
          .send({});
        expect(control.status).toBe(200);
        expect(control.body.changed).toBe(true);
        if (enabled)
          expect(control.body.user).toMatchObject({ userId: ownerId, credential: 'cookie' });
        expect(writes).toHaveBeenCalledExactlyOnceWith(route);
        writes.mockClear();

        const refused = await request(fixtureServer)
          .post(route)
          .set('Host', `localhost:${env.DORKOS_PORT}`)
          .set('Origin', `http://localhost:${env.DORKOS_PORT + 1357}`)
          .set('Cookie', cookie)
          .send({});
        expect(refused.status).toBe(403);
        expect(refused.body.code).toBe('origin_not_allowed');
        expect(refused.headers['access-control-allow-origin']).toBeUndefined();
        expect(writes).not.toHaveBeenCalled();
      }
    }
  );

  describe('auth.enabled = false (zero-overhead pass-through)', () => {
    it('lets every route through with no credentials', async () => {
      setAuthEnabled(false);
      expect((await request(fixtureServer).get('/api/sessions')).status).toBe(200);
      expect((await request(fixtureServer).get('/mcp')).status).toBe(200);
      expect((await request(fixtureServer).get('/')).status).toBe(200);
    });

    it('attaches no user when disabled', async () => {
      setAuthEnabled(false);
      const res = await request(fixtureServer).get('/api/sessions');
      expect(res.body.user).toBeNull();
    });
  });

  describe('auth.enabled = true', () => {
    it('returns 401 AUTH_REQUIRED on a gated route with no credentials', async () => {
      setAuthEnabled(true);
      const res = await request(fixtureServer).get('/api/sessions');
      expect(res.status).toBe(401);
      expect(res.body).toEqual({ error: 'Unauthorized', code: 'AUTH_REQUIRED' });
    });

    it('gates /mcp with no credentials', async () => {
      setAuthEnabled(true);
      const res = await request(fixtureServer).get('/mcp');
      expect(res.status).toBe(401);
      expect(res.body).toEqual({ error: 'Unauthorized', code: 'AUTH_REQUIRED' });
    });

    it('gates uppercased path variants (Express routes case-insensitively)', async () => {
      setAuthEnabled(true);
      // `/API/sessions` and `/MCP` resolve to the same handlers as their
      // lowercase forms, so the gate must normalize case — otherwise a mixed-case
      // prefix would slip past the gate yet still reach the protected route.
      for (const p of ['/API/sessions', '/Api/Sessions', '/MCP']) {
        const res = await request(fixtureServer).get(p);
        expect(res.status, `expected ${p} to be gated`).toBe(401);
        expect(res.body).toEqual({ error: 'Unauthorized', code: 'AUTH_REQUIRED' });
      }
    });

    it('does not gate non-API paths (SPA assets load so login can render)', async () => {
      setAuthEnabled(true);
      const res = await request(fixtureServer).get('/');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ spa: true });
    });

    it('keeps /api/health reachable without credentials', async () => {
      setAuthEnabled(true);
      const res = await request(fixtureServer).get('/api/health');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ status: 'ok' });
    });

    it('gates /api/health/deep even though /api/health is exempt', async () => {
      setAuthEnabled(true);
      const res = await request(fixtureServer).get('/api/health/deep');
      expect(res.status).toBe(401);
      expect(res.body?.code).toBe('AUTH_REQUIRED');
    });

    // Express routes non-strictly and case-insensitively, so every spelling
    // below reaches the same handler. An exact-string carve-out out of the
    // `/api/health/` prefix exemption caught only the first one, and the rest
    // returned the whole report with no credential.
    it.each([
      ['trailing slash', '/api/health/deep/'],
      ['doubled trailing slash', '/api/health/deep//'],
      // The normalizer's trailing-slash strip was `/\/+$/` — quadratic in shape
      // on the pre-auth path every request takes (CodeQL js/polynomial-redos).
      // The collapse before it means a single `\/$/` answers identically, and
      // these longer runs are what says so.
      ['tripled trailing slash', '/api/health/deep///'],
      ['a long run of trailing slashes', `/api/health/deep${'/'.repeat(2_000)}`],
      ['internal and trailing runs', '/api/health//deep//'],
      ['uppercase', '/API/HEALTH/DEEP'],
      ['mixed case with trailing slash', '/Api/Health/Deep/'],
    ])('gates /api/health/deep spelled with a %s', async (_name, path) => {
      setAuthEnabled(true);
      const res = await request(fixtureServer).get(path);
      expect(res.status).toBe(401);
      expect(res.body?.code).toBe('AUTH_REQUIRED');
    });

    // The diagnostic surface is ALWAYS mounted — that is the whole posture — so
    // nothing but this gate keeps it operator-only. An exact-string carve-out
    // out of a prefix exemption is precisely how `/api/health/deep/` once
    // leaked the full report with no credential; these pin that this surface
    // has no such carve-out to slip out of, however the path is spelled.
    it.each([
      ['plain', '/api/debug/dispatches'],
      ['trailing slash', '/api/debug/dispatches/'],
      ['doubled trailing slash', '/api/debug/dispatches//'],
      ['doubled inner slash', '/api/debug//dispatches'],
      ['uppercase', '/API/DEBUG/DISPATCHES'],
      ['mixed case with trailing slash', '/Api/Debug/Refusals/'],
      ['dot segment', '/api/debug/./refusals'],
    ])('gates /api/debug spelled with a %s', async (_name, spelling) => {
      setAuthEnabled(true);
      const res = await request(fixtureServer).get(spelling);
      expect(res.status).toBe(401);
      expect(res.body?.code).toBe('AUTH_REQUIRED');
    });

    it('lets the operator through to /api/debug once signed in', async () => {
      // The other half: a gate that refused everybody would pass the test above
      // while making the surface useless.
      setAuthEnabled(true);
      const res = await request(fixtureServer).get('/api/debug/dispatches').set('Cookie', cookies);
      expect(res.status).toBe(200);
    });

    // A video link plays in a frame that carries no cookie: its whole ticket is
    // the credential (DOR-4321). Only that exact shape passes, so the routes of
    // an app called `media` stay gated.
    const TICKET = 'Ab0_-'.repeat(8) + 'xyz';
    it('lets a video link through by its whole ticket alone', async () => {
      setAuthEnabled(true);
      expect(TICKET).toHaveLength(43);
      const res = await request(fixtureServer).get(`/api/extensions/media/${TICKET}`);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ reached: true });
    });

    it.each([
      ['a short ticket', `/api/extensions/media/${TICKET.slice(1)}`],
      ['a longer ticket', `/api/extensions/media/${TICKET}x`],
      ['a path after the ticket', `/api/extensions/media/${TICKET}/secrets`],
      ['an app called media', '/api/extensions/media/secrets'],
      ['the mint of an app called media', '/api/extensions/media/media-tickets'],
      ['another app', `/api/extensions/clips/${TICKET}`],
      // Only the router's own spelling is exempt, so a later
      // `/api/extensions/:id/:param` route never loses the cookie gate.
      ['the route in capitals', `/api/extensions/MEDIA/${TICKET}`],
      ['the route in mixed case', `/api/extensions/Media/${TICKET}`],
      ['the prefix in capitals', `/API/Extensions/media/${TICKET}`],
    ])('gates %s', async (_name, path) => {
      setAuthEnabled(true);
      const res = await request(fixtureServer).get(path);
      expect(res.status).toBe(401);
      expect(res.body?.code).toBe('AUTH_REQUIRED');
    });

    it('still exempts the liveness probe with a trailing slash', async () => {
      setAuthEnabled(true);
      const res = await request(fixtureServer).get('/api/health/');
      expect(res.status).not.toBe(401);
    });

    it('keeps /api/auth/* reachable without credentials (sign-in must work)', async () => {
      setAuthEnabled(true);
      // A bad sign-in body reaches Better Auth (its own 4xx), never the gate's
      // AUTH_REQUIRED — proving the exemption lets the request through.
      const res = await request(fixtureServer)
        .post('/api/auth/sign-in/email')
        .set('Origin', ORIGIN)
        .send({ email: OWNER_EMAIL, password: 'wrong-password' });
      expect(res.body?.code).not.toBe('AUTH_REQUIRED');
    });

    it('allows a gated route with a valid session cookie and attaches the user', async () => {
      setAuthEnabled(true);
      const res = await request(fixtureServer).get('/api/sessions').set('Cookie', cookies);
      expect(res.status).toBe(200);
      // The attached identity says WHICH credential proved it, because a few
      // writes are reserved for a person in the cockpit (DOR-501).
      expect(res.body.user).toMatchObject({ userId: ownerId, credential: 'cookie' });
    });

    it('allows a gated route with a valid API key Bearer and attaches the user', async () => {
      setAuthEnabled(true);
      const res = await request(fixtureServer)
        .get('/api/sessions')
        .set('Authorization', `Bearer ${apiKey}`);
      expect(res.status).toBe(200);
      expect(res.body.user).toEqual({ ...KEY_USER, userId: ownerId, credentialId: apiKeyId });
    });

    it('returns 401 AUTH_REQUIRED with an invalid API key Bearer', async () => {
      setAuthEnabled(true);
      const res = await request(fixtureServer)
        .get('/api/sessions')
        .set('Authorization', 'Bearer not-a-real-key');
      expect(res.status).toBe(401);
      expect(res.body).toEqual({ error: 'Unauthorized', code: 'AUTH_REQUIRED' });
    });
  });

  describe('verifyRequestAuth (the shared verifier reused by MCP auth in 1.4)', () => {
    // The `credential` field is asserted, not incidental. A few writes are
    // reserved for a person in the cockpit rather than for anything holding a
    // valid credential, and this is the only place the difference is observable
    // — a per-user API key satisfies the gate exactly as a browser session does
    // (DOR-474), so if these two returned the same shape those writes would have
    // nothing to branch on. The plain-header cases read a request's facts as a
    // route builds them.
    describe("on a request's facts", () => {
      it('resolves a cookie identity, and says the cookie is what proved it', async () => {
        const req = await requestFactsFor({
          headers: { cookie: cookies.join('; '), host: 'localhost' },
        });
        expect(await verifyRequestAuth(req)).toEqual({
          userId: ownerId,
          credential: 'cookie',
          sessionId: expect.any(String),
          route: 'local',
        });
      });

      it('resolves a Bearer API key identity, and says it was NOT a cookie', async () => {
        const req = await requestFactsFor({
          headers: { authorization: `Bearer ${apiKey}` },
        });
        expect(await verifyRequestAuth(req)).toEqual({
          ...KEY_USER,
          userId: ownerId,
          credentialId: apiKeyId,
        });
      });

      it('never labels an x-api-key caller a cookie caller (pins a Better Auth default)', async () => {
        // The `credential` label is only honest because Better Auth's apiKey plugin
        // cannot mint a SESSION from an `x-api-key` header. That behavior is gated
        // on `enableSessionForAPIKeys`, which defaults to `false`, and DorkOS calls
        // bare `apiKey()` with no config — so the default is load-bearing for a
        // guard in another module and nothing else in the repo asserts it.
        //
        // If a future version flips that default, `getSession` would answer for a
        // key-bearing request and this identity would come back labelled `cookie`,
        // silently handing a per-user API key the one thing the cookie bar exists
        // to withhold. This test goes red on that day, which is the entire point.
        const req = await requestFactsFor({ headers: { 'x-api-key': apiKey } });
        const resolved = await verifyRequestAuth(req);
        expect(resolved?.credential).not.toBe('cookie');
        // Today it resolves to nothing at all: `x-api-key` is not the Bearer header
        // this codebase reads, so neither path claims it.
        expect(resolved).toBeNull();
      });

      it('returns null with no credentials', async () => {
        const req = await requestFactsFor({ headers: {} });
        expect(await verifyRequestAuth(req)).toBeNull();
      });

      it('returns null with an invalid Bearer key', async () => {
        const req = await requestFactsFor({
          headers: { authorization: 'Bearer nope' },
        });
        expect(await verifyRequestAuth(req)).toBeNull();
      });
    });

    it('leaves a renewal-due original row unchanged while the ordinary verifier can renew it', async () => {
      const signedIn = await request(fixtureServer)
        .post('/api/auth/sign-in/email')
        .set('Origin', ORIGIN)
        .send({ email: OWNER_EMAIL, password: OWNER_PASSWORD });
      expect(signedIn.status).toBe(200);
      // Keep the actual signed token, omit its snapshot cookie so the default peer
      // also reads this SAME real database row instead of a still-fresh cache.
      const issuedCookies = signedIn.headers['set-cookie'] as unknown as string[];
      const signedToken = issuedCookies
        .map((value) => value.split(';', 1)[0]!)
        .find((value) => value.split('=', 1)[0]!.endsWith('.session_token'));
      expect(signedToken).toEqual(expect.any(String));
      const req = { headers: { cookie: signedToken!, host: 'localhost' }, ...AT_THIS_COMPUTER };
      const auth = getAuth()!;
      const original = await auth.api.getSession({
        headers: new Headers({ cookie: signedToken! }),
        query: { disableCookieCache: true, disableRefresh: true },
      });
      expect(original?.session.id).toEqual(expect.any(String));
      const context = await auth.$context;
      const { expiresIn, updateAge } = context.sessionConfig;
      expect(expiresIn).toBeGreaterThan(updateAge);
      const now = Date.now();
      const dueExpiry = new Date(now + (expiresIn - updateAge) * 1000 - 1000);
      const dueUpdate = new Date(now - updateAge * 1000 - 1000);
      expect(dueExpiry.getTime()).toBeGreaterThan(now);
      db.update(session)
        .set({ expiresAt: dueExpiry, updatedAt: dueUpdate })
        .where(eq(session.id, original!.session.id))
        .run();
      const readOriginal = () =>
        db.select().from(session).where(eq(session.id, original!.session.id)).get()!;
      const before = readOriginal();
      // Exact production renewal condition from Better Auth, with the row still live.
      expect(before.expiresAt.getTime() - expiresIn * 1000 + updateAge * 1000).toBeLessThanOrEqual(
        now
      );
      const observer = vi.spyOn(auth.api, 'getSession');
      try {
        expect(
          await verifyRequestAuth(req, {
            sessionFreshness: 'server-store',
          })
        ).toMatchObject({ userId: ownerId, credential: 'cookie' });
        expect(observer).toHaveBeenLastCalledWith(
          expect.objectContaining({ query: { disableCookieCache: true, disableRefresh: true } })
        );
        const afterFresh = readOriginal();
        expect(afterFresh.expiresAt).toEqual(before.expiresAt);
        expect(afterFresh.updatedAt).toEqual(before.updatedAt);
        // Healthy ordinary peer proves a due original row actually can renew.
        expect(await verifyRequestAuth(req)).toMatchObject({
          userId: ownerId,
          credential: 'cookie',
        });
        expect(observer).toHaveBeenLastCalledWith({ headers: expect.any(Headers) });
        const afterOrdinary = readOriginal();
        expect(afterOrdinary.id).toBe(before.id);
        expect(afterOrdinary.expiresAt.getTime()).toBeGreaterThan(before.expiresAt.getTime());
        expect(afterOrdinary.updatedAt.getTime()).toBeGreaterThan(before.updatedAt.getTime());
      } finally {
        observer.mockRestore();
      }
    });

    it('refuses a revoked database session even while its signed cookie cache remains usable', async () => {
      const signIn = await request(fixtureServer)
        .post('/api/auth/sign-in/email')
        .set('Origin', ORIGIN)
        .send({ email: OWNER_EMAIL, password: OWNER_PASSWORD });
      expect(signIn.status).toBe(200);
      const freshCookies = signIn.headers['set-cookie'] as unknown as string[];
      const req = {
        headers: { cookie: freshCookies.join('; '), host: 'localhost' },
        ...AT_THIS_COMPUTER,
      };
      const original = await getAuth()!.api.getSession({
        headers: new Headers({ cookie: req.headers.cookie! }),
        query: { disableCookieCache: true, disableRefresh: true },
      });
      expect(original?.session.id).toEqual(expect.any(String));
      expect(await verifyRequestAuth(req)).toMatchObject({ userId: ownerId, credential: 'cookie' });
      db.delete(session).where(eq(session.id, original!.session.id)).run();
      expect(await verifyRequestAuth(req)).toMatchObject({ userId: ownerId, credential: 'cookie' });
      expect(
        await verifyRequestAuth(req, {
          sessionFreshness: 'server-store',
        })
      ).toBeNull();
    });

    it('refuses a write with a revoked cached cookie while healthy cookie and API-key writes still work', async () => {
      setAuthEnabled(true);
      const signedIn = await request(fixtureServer)
        .post('/api/auth/sign-in/email')
        .set('Origin', ORIGIN)
        .send({ email: OWNER_EMAIL, password: OWNER_PASSWORD });
      expect(signedIn.status).toBe(200);
      const cookie = (signedIn.headers['set-cookie'] as unknown as string[]).join('; ');
      const original = await getAuth()!.api.getSession({
        headers: new Headers({ cookie }),
        query: { disableCookieCache: true, disableRefresh: true },
      });
      expect(original?.session.id).toEqual(expect.any(String));
      expect(
        (await request(fixtureServer).post('/api/sessions').set('Cookie', cookie)).status
      ).toBe(200);
      db.delete(session).where(eq(session.id, original!.session.id)).run();
      // Prove the stale credential remains cache-valid, then reach the real HTTP gate.
      expect((await request(fixtureServer).get('/api/sessions').set('Cookie', cookie)).status).toBe(
        200
      );
      const refused = await request(fixtureServer).post('/api/sessions').set('Cookie', cookie);
      expect(refused.status).toBe(401);
      expect(refused.body).toEqual({ error: 'Unauthorized', code: 'AUTH_REQUIRED' });
      const program = await request(fixtureServer)
        .post('/api/sessions')
        .set('Authorization', `Bearer ${apiKey}`);
      expect(program.status).toBe(200);
      expect(program.body.user.credential).toBe('api-key');
    });
  });
});
