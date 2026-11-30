/**
 * A presented key is a program in every posture, and passes only as one live
 * `Authorization: Bearer` per-user key with no session beside it (DOR-5313,
 * spec `send-to-an-agent` §6.2, Security t1j term 1). Before this, with login
 * off, the gate never read a key, so a script holding a revoked key acted as
 * the person.
 *
 * Better Auth is real, on a throwaway database and data folder: the cookie and
 * every key are the genuine article, and a revoked key is really deleted.
 * Each refusal is the same `401`, whatever went wrong, and is logged by its
 * code alone.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import type { IncomingHttpHeaders, IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { apikey, createDb, credentialMarks, eq, runMigrations, user, type Db } from '@dorkos/db';

import {
  decideSessionGate,
  onProgramKeyVerified,
  TEST_SERVICES_WITH_OWN_BEARERS,
} from '../session-gate.js';
import { initAuth, isBetterAuthKeyRefusal } from '../index.js';
import { seedLegacyMcpApiKey } from '../seed-legacy-mcp-key.js';
import { configManager, initConfigManager } from '../../config-manager.js';
import { authorizeStreamUpgrade, upgradeCaller } from '../../streams/stream-upgrade-auth.js';
import { wirePersonGate } from '../../../../startup/person-gate.js';
import { ownerOnlyAudience, readCallerPrincipal } from '../../../../lib/caller-principal.js';
import { logger } from '../../../../lib/logger.js';
import { presentsProgramCredential } from '../../../../lib/http/program-credential.js';
import { isPersonTurn, requireOperatorCookieUnderLogin } from '../../../../lib/caller-authority.js';
import { composedListener } from '../../../../http/__tests__/composed-listener.js';
import { MainRequestAdmission } from '../../lifecycle/main-request-admission.js';
import { Hono } from 'hono';
import type { ApiEnv } from '../../../../http/api-chain.js';
import { env } from '../../../../env.js';
import { addTestControlGroup } from '../../../../routes/test-control.js';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';

const home = mkdtempSync(path.join(tmpdir(), 'dorkos-presented-key-'));
const target = swappableServer();
afterAll(() => rmSync(home, { recursive: true, force: true }));

let db: Db;
let auth: ReturnType<typeof initAuth>;
let cookie = '';
let ownerId = '';
/** Live keys, by what each one is. */
const keys = { good: '', revoked: '', disabled: '', expired: '' };
const keyIds = { good: '', revoked: '', disabled: '', expired: '' };
const LEGACY_KEY = 'legacy-mcp-key-from-an-old-config-0000000000';

beforeAll(async () => {
  initConfigManager(home);
  db = createDb(path.join(home, 'auth.db'));
  runMigrations(db);
  auth = initAuth(db, home);
  const signUp = await auth.api.signUpEmail({
    body: {
      email: 'owner' + '@' + 'dork.test',
      password: 'correct-horse-battery-staple',
      name: 'Owner',
    },
    asResponse: true,
  });
  cookie = signUp.headers
    .getSetCookie()
    .map((value) => value.split(';')[0])
    .join('; ');
  ownerId = db.select().from(user).get()!.id;
  for (const name of Object.keys(keys) as (keyof typeof keys)[]) {
    const created = await auth.api.createApiKey({ body: { userId: ownerId, name } });
    keys[name] = created.key;
    keyIds[name] = created.id;
  }
  db.delete(apikey).where(eq(apikey.id, keyIds.revoked)).run();
  db.update(apikey).set({ enabled: false }).where(eq(apikey.id, keyIds.disabled)).run();
  db.update(apikey)
    .set({ expiresAt: new Date('2026-01-01T00:00:00.000Z') })
    .where(eq(apikey.id, keyIds.expired))
    .run();
  configManager.set('mcp', { ...configManager.get('mcp'), apiKey: LEGACY_KEY });
  await seedLegacyMcpApiKey(db);
  // A stream upgrade asks the person gate, as the full server wires it (C6).
  wirePersonGate();
}, 60_000);

/** Login off at this computer, or "Ask for a password on this computer too" on. */
type Posture = 'login off' | 'login on';
const POSTURES: Posture[] = ['login off', 'login on'];

function setPosture(posture: Posture): void {
  configManager.set('auth', { ...configManager.get('auth'), enabled: posture === 'login on' });
}

beforeEach(() => setPosture('login off'));

/** A request from this computer, as the gate reads one, with Node's raw header list. */
function facts(headers: IncomingHttpHeaders = {}, rawHeaders?: string[]) {
  const all = { host: 'localhost:4242', ...headers };
  return {
    headers: all,
    rawHeaders: rawHeaders ?? Object.entries(all).flatMap(([name, value]) => [name, String(value)]),
    peerAddress: '127.0.0.1',
    ingress: 'direct' as const,
  };
}

const gate = (
  headers: IncomingHttpHeaders,
  method = 'POST',
  route = '/api/config',
  rawHeaders?: string[]
) => decideSessionGate(method, route, facts(headers, rawHeaders));

/** The same request as a stream upgrade. */
const upgrade = (headers: IncomingHttpHeaders, rawHeaders?: string[]) => {
  const request = facts(headers, rawHeaders);
  return authorizeStreamUpgrade(
    {
      headers: request.headers,
      rawHeaders: request.rawHeaders,
      socket: { remoteAddress: '127.0.0.1' },
    } as unknown as IncomingMessage,
    async () => undefined
  );
};

/**
 * Two `Authorization: Bearer` headers, as Node's raw list keeps them, spelled
 * in two cases; `headers` keeps the first.
 */
function twoBearers(): { headers: IncomingHttpHeaders; raw: string[] } {
  const first = `Bearer ${keys.good}`;
  return {
    headers: { authorization: first },
    raw: ['host', 'localhost:4242', 'authorization', first, 'AUTHORIZATION', `Bearer ${keys.good}`],
  };
}

/** Every way a presented key fails, by what is wrong with it. */
function refusals(): [string, IncomingHttpHeaders][] {
  return [
    ['an unknown key', { authorization: 'Bearer dk_not_a_key_anyone_made' }],
    ['a revoked key', { authorization: `Bearer ${keys.revoked}` }],
    ['a disabled key', { authorization: `Bearer ${keys.disabled}` }],
    ['an expired key', { authorization: `Bearer ${keys.expired}` }],
    ['a malformed bearer', { authorization: 'Bearer' }],
    ['extra text after the key', { authorization: `Bearer ${keys.good} extra` }],
    ['another scheme', { authorization: 'Token x' }],
    ['a bare x-api-key', { 'x-api-key': keys.good }],
    ['two keys', { authorization: `Bearer ${keys.good}`, 'x-api-key': keys.good }],
    [
      'a proxy credential beside the key',
      { authorization: `Bearer ${keys.good}`, 'proxy-authorization': 'Basic x' },
    ],
    ['a signed-in session beside the key', { authorization: `Bearer ${keys.good}`, cookie }],
  ];
}

describe.each(POSTURES)('a presented key, %s', (posture) => {
  beforeEach(() => setPosture(posture));

  it.each(['Bearer', 'bearer', 'BEARER'])(
    'is the program a live key names, as %s',
    async (scheme) => {
      const decision = await gate({ authorization: `${scheme} ${keys.good}` });
      expect(decision).toEqual({
        allowed: true,
        user: { userId: ownerId, credential: 'api-key', credentialId: keyIds.good },
      });
    }
  );

  it('refuses two Authorization headers, on the gate and on a stream upgrade', async () => {
    const { headers, raw } = twoBearers();
    expect(await gate(headers, 'POST', '/api/config', raw)).toEqual({ allowed: false });
    expect((await upgrade(headers, raw)).ok).toBe(false);
  });

  it('treats Basic alone as no header: the posture decides', async () => {
    const basic = { authorization: 'Basic dG9vOmxzZWNyZXQ=' };
    const decision = await gate(basic);
    expect(decision).toEqual(posture === 'login off' ? { allowed: true } : { allowed: false });
    expect(presentsProgramCredential(facts(basic))).toBe(false);
  });

  it('refuses every failure with the same answer, and logs it by code alone', async () => {
    // Every level is watched: a key, or which way it failed, must reach none of them.
    const [debug, info, warn, error] = (['debug', 'info', 'warn', 'error'] as const).map((level) =>
      vi.spyOn(logger, level)
    );
    try {
      for (const [name, headers] of refusals()) {
        expect(await gate(headers), name).toEqual({ allowed: false });
        expect((await upgrade(headers)).ok, name).toBe(false);
      }
      const refusalsLogged = debug.mock.calls.filter(
        ([message]) => message === '[Auth] A presented key was refused'
      );
      expect(refusalsLogged.length).toBeGreaterThanOrEqual(refusals().length);
      for (const [, meta] of refusalsLogged) {
        expect(Object.keys(meta as object)).toEqual(['code']);
      }
      const everything = JSON.stringify([debug, info, warn, error].map((spy) => spy.mock.calls));
      for (const key of Object.values(keys)) expect(everything).not.toContain(key);
      // No line tells an unknown key from a revoked, disabled or expired one.
      expect(everything).not.toMatch(/disabled|expired|Invalid API key/);
    } finally {
      for (const spy of [debug, info, warn, error]) spy.mockRestore();
    }
  });

  it('refuses a key revoked a moment ago on its very next request', async () => {
    const created = await auth.api.createApiKey({ body: { userId: ownerId, name: 'revoke-me' } });
    expect((await gate({ authorization: `Bearer ${created.key}` })).allowed).toBe(true);
    db.delete(apikey).where(eq(apikey.id, created.id)).run();
    expect(await gate({ authorization: `Bearer ${created.key}` })).toEqual({ allowed: false });
  });

  it('is a program on a stream upgrade too, never the owner-only audience', async () => {
    const headers = { authorization: `Bearer ${keys.good}` };
    const decision = await upgrade(headers);
    expect(decision).toMatchObject({
      ok: true,
      locals: { user: { credential: 'api-key', credentialId: keyIds.good } },
    });
    if (!decision.ok) throw new Error('refused');
    const principal = readCallerPrincipal(upgradeCaller(headers, decision.locals));
    expect(principal).toEqual({ kind: 'program', userId: ownerId, keyId: keyIds.good });
    expect(ownerOnlyAudience(principal)).toBe(false);
  });

  it('marks the seeded legacy MCP key a peer, never a program', async () => {
    const decision = await gate({ authorization: `Bearer ${LEGACY_KEY}` });
    expect(decision).toMatchObject({ allowed: true, user: { legacyMcpKey: true } });
  });
});

describe('a request with no key', () => {
  it('passes with nothing when login is off, and needs a credential when it is on', async () => {
    expect(await gate({})).toEqual({ allowed: true });
    expect((await upgrade({})).ok).toBe(true);
    setPosture('login on');
    expect(await gate({})).toEqual({ allowed: false });
    expect(await gate({ cookie })).toMatchObject({ allowed: true, user: { credential: 'cookie' } });
  });
});

describe('the outside MCP endpoint', () => {
  it('is left to its own authorizer, whose credentials are not per-user keys', async () => {
    // The local token and the override key are bearers the session gate cannot
    // verify; `decideMcpAuth` decides them.
    expect(await gate({ authorization: 'Bearer dork_mcp_local_token' }, 'POST', '/mcp')).toEqual({
      allowed: true,
    });
  });
});

describe('the legacy MCP key’s mark', () => {
  it('lands with the seeded key', () => {
    const seeded = db.select().from(apikey).where(eq(apikey.name, 'Legacy MCP key')).get();
    expect(seeded).toBeDefined();
    expect(db.select().from(credentialMarks).all()).toEqual([
      { keyId: seeded!.id, mark: 'legacy-mcp' },
    ]);
  });
});

describe('a tunnel’s Basic auth', () => {
  it('reads as the person beside the owner’s cookie, over the tunnel', async () => {
    // The browser sends Basic on every request once the tunnel asks for it. It is
    // no DorkOS credential, so the owner's own session decides (Security t1j).
    setPosture('login on');
    const atDesk = await gate({ authorization: 'Basic dG9vOmxzZWNyZXQ=', cookie });
    expect(atDesk).toMatchObject({ allowed: true, user: { credential: 'cookie' } });
    const overTunnel = {
      ...facts({ authorization: 'Basic dG9vOmxzZWNyZXQ=', cookie }),
      ingress: 'own-tunnel' as const,
      method: 'POST',
      user: {
        userId: ownerId,
        credential: 'cookie' as const,
        sessionId: 's',
        route: 'tunnel' as const,
      },
      agentIdentity: undefined,
    };
    expect(presentsProgramCredential(overTunnel)).toBe(false);
    expect(isPersonTurn(overTunnel)).toBe(true);
  });
});

describe('a program at a cookie bar, login on', () => {
  it('is refused: a key is never the person', async () => {
    setPosture('login on');
    const decision = await gate({ authorization: `Bearer ${keys.good}` });
    if (!decision.allowed || !decision.user) throw new Error('the key should verify');
    const refusal = requireOperatorCookieUnderLogin(
      { ...facts({ authorization: `Bearer ${keys.good}` }), method: 'POST', user: decision.user },
      'this'
    );
    expect(refusal?.status).toBe(403);
  });
});

describe('the test-mode services that take bearers of their own', () => {
  it('are exactly two, matched on a path segment boundary', async () => {
    expect([...TEST_SERVICES_WITH_OWN_BEARERS]).toEqual([
      '/api/test/mcp-oauth',
      '/api/test/fake-inference',
    ]);
    const bogus = { authorization: 'Bearer issued-by-a-test-service' };
    expect(await gate(bogus, 'POST', '/api/test/mcp-oauth/mcp')).toEqual({ allowed: true });
    expect(await gate(bogus, 'POST', '/api/test/fake-inference/v1/chat')).toEqual({
      allowed: true,
    });
    expect(await gate(bogus, 'POST', '/api/test/mcp-oauth-x')).toEqual({ allowed: false });
    expect(await gate(bogus, 'POST', '/api/test/fake-inferences')).toEqual({ allowed: false });
  });

  it('answer 404 in a production composition, whatever bearer is sent', async () => {
    // The server's real routing, with no test runtime and no test-control deps.
    expect(env.DORKOS_TEST_RUNTIME).toBe(false);
    // Hang a group under `/api/test` as test-mode boot hangs the fake inference
    // stream. The real one refuses to be built outside test mode; this stand-in
    // answers, so only the composition itself can keep it off a production server.
    const standIn = new Hono<ApiEnv>();
    standIn.post('/v1/chat/completions', (c) => c.json({ stood: 'in' }));
    addTestControlGroup('/fake-inference', standIn);
    target.mount(composedListener(new MainRequestAdmission()));
    for (const route of [
      '/api/test/mcp-oauth/mcp',
      '/api/test/mcp-oauth/token',
      '/api/test/fake-inference/v1/chat/completions',
    ]) {
      const res = await request(target.server)
        .post(route)
        .set('Authorization', 'Bearer bogus')
        .send({});
      expect(res.status, route).toBe(404);
    }
  });
});

describe('two Authorization headers on the wire', () => {
  /**
   * Send a request through the server's real chain with a real Node client, to
   * a path no route serves: past the gate it is a 404, refused it is a 401.
   */
  function send(authorization: string | string[]): Promise<number> {
    target.mount(composedListener(new MainRequestAdmission()));
    const { port } = target.server.address() as AddressInfo;
    return new Promise((resolve, reject) => {
      const req = httpRequest({
        host: '127.0.0.1',
        port,
        path: '/api/no-door-here',
        method: 'GET',
      });
      req.setHeader('Authorization', authorization);
      req.on('response', (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      req.on('error', reject);
      req.end();
    });
  }

  it('are refused, though one of them alone passes', async () => {
    expect(await send(`Bearer ${keys.good}`)).toBe(404);
    expect(await send([`Bearer ${keys.good}`, `Bearer ${keys.good}`])).toBe(401);
  });
});

// A program's claims stay alive only on its own calls (DOR-5463): the `context.caller` rule.
describe('a program call that keeps its claims alive', () => {
  it('is heard only for the program’s own call, never an agent’s, a retry’s or a peer’s', async () => {
    const heard: string[] = [];
    const stop = onProgramKeyVerified((keyId) => heard.push(keyId));
    try {
      const key = { authorization: `Bearer ${keys.good}` };
      expect((await gate(key)).allowed).toBe(true);
      expect((await gate({ ...key, 'x-dorkos-agent': 'made-up-agent-token' })).allowed).toBe(true);
      expect((await gate({ ...key, 'x-dorkos-approval': 'approval-1' })).allowed).toBe(true);
      expect((await gate({ authorization: `Bearer ${LEGACY_KEY}` })).allowed).toBe(true);
      expect(heard).toEqual([keyIds.good]);
    } finally {
      stop();
    }
  });
});

describe('the apiKey plugin’s own log line', () => {
  it('is dropped for a refused key, and kept for a real failure', () => {
    const line = 'Failed to validate API key:';
    expect(isBetterAuthKeyRefusal(line, [{ status: 'UNAUTHORIZED' }])).toBe(true);
    expect(isBetterAuthKeyRefusal(line, [{ status: 'TOO_MANY_REQUESTS' }])).toBe(true);
    expect(isBetterAuthKeyRefusal(line, [new Error('SQLITE_BUSY: database is locked')])).toBe(
      false
    );
    expect(isBetterAuthKeyRefusal('Failed to delete expired API keys:', [{}])).toBe(false);
  });
});
