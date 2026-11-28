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
import type { IncomingHttpHeaders, IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { apikey, createDb, credentialMarks, eq, runMigrations, user, type Db } from '@dorkos/db';

import { initAuth } from '../index.js';
import { decideSessionGate } from '../session-gate.js';
import { seedLegacyMcpApiKey } from '../seed-legacy-mcp-key.js';
import { configManager, initConfigManager } from '../../config-manager.js';
import { authorizeStreamUpgrade, upgradeCaller } from '../../streams/stream-upgrade-auth.js';
import { ownerOnlyAudience, readCallerPrincipal } from '../../../../lib/caller-principal.js';
import { logger } from '../../../../lib/logger.js';

const home = mkdtempSync(path.join(tmpdir(), 'dorkos-presented-key-'));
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
}, 60_000);

/** Login off at this computer, or "Ask for a password on this computer too" on. */
type Posture = 'login off' | 'login on';
const POSTURES: Posture[] = ['login off', 'login on'];

function setPosture(posture: Posture): void {
  configManager.set('auth', { ...configManager.get('auth'), enabled: posture === 'login on' });
}

beforeEach(() => setPosture('login off'));

/** A request from this computer, as the gate reads one. */
function facts(headers: IncomingHttpHeaders = {}) {
  return {
    headers: { host: 'localhost:4242', ...headers },
    peerAddress: '127.0.0.1',
    ingress: 'direct' as const,
  };
}

const gate = (headers: IncomingHttpHeaders, method = 'POST', route = '/api/config') =>
  decideSessionGate(method, route, facts(headers));

/** The same request as a stream upgrade. */
const upgrade = (headers: IncomingHttpHeaders) =>
  authorizeStreamUpgrade(
    {
      headers: { host: 'localhost:4242', ...headers },
      socket: { remoteAddress: '127.0.0.1' },
    } as unknown as IncomingMessage,
    async () => undefined
  );

/** Every way a presented key fails, by what is wrong with it. */
function refusals(): [string, IncomingHttpHeaders][] {
  return [
    ['an unknown key', { authorization: 'Bearer dk_not_a_key_anyone_made' }],
    ['a revoked key', { authorization: `Bearer ${keys.revoked}` }],
    ['a disabled key', { authorization: `Bearer ${keys.disabled}` }],
    ['an expired key', { authorization: `Bearer ${keys.expired}` }],
    ['a malformed bearer', { authorization: 'Bearer' }],
    ['another scheme', { authorization: `Basic ${keys.good}` }],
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

  it('is the program a live key names', async () => {
    const decision = await gate({ authorization: `Bearer ${keys.good}` });
    expect(decision).toEqual({
      allowed: true,
      user: { userId: ownerId, credential: 'api-key', credentialId: keyIds.good },
    });
  });

  it('refuses every failure with the same answer, and logs it by code alone', async () => {
    const debug = vi.spyOn(logger, 'debug');
    const error = vi.spyOn(logger, 'error');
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
      const everything = JSON.stringify([debug.mock.calls, error.mock.calls]);
      for (const key of Object.values(keys)) expect(everything).not.toContain(key);
      // No line tells an unknown key from a revoked, disabled or expired one.
      expect(everything).not.toMatch(/disabled|expired|Invalid API key/);
    } finally {
      debug.mockRestore();
      error.mockRestore();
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
