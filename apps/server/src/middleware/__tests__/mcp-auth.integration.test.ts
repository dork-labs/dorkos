/**
 * @vitest-environment node
 *
 * End-to-end MCP auth over a real Better Auth instance, exercising the full
 * `/mcp` chain the way `http/hono-api.ts` wires it: the Hono chain's body parse
 * and session gate (task 1.2), then `honoMcpAuth('mcp')`. Covers both
 * `config.auth.enabled` modes, the login-off read-only carve-out, the helpful
 * 401 body, and every credential acceptor (env override, per-user key, revoked
 * key, and the per-instance local token), and the old shared key opening nothing.
 *
 * The local-token module is mocked to a known value/path so the acceptor and the
 * 401 body are deterministic; everything else (auth, session gate, the middleware
 * itself) is real.
 */
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { RequestListener, Server } from 'node:http';
import { Hono } from 'hono';
import request, { type Test } from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { createDb, runMigrations, user, apikey, eq, type Db } from '@dorkos/db';

/** A valid local token (dork_mcp_local_ + 64 hex) the acceptor should accept. */
const LOCAL_TOKEN = `dork_mcp_local_${'a'.repeat(64)}`;
/** The resolved token file path the 401 body must name (never the value). */
const TOKEN_PATH = '/tmp/dork/mcp-local-token';

// The per-instance local token (DOR-278) — mocked so the acceptor + 401 body are
// deterministic. Auth and the session gate stay real.
vi.mock('../../services/core/auth/mcp-local-token.js', () => ({
  getMcpLocalToken: vi.fn(() => LOCAL_TOKEN),
  getMcpLocalTokenPath: vi.fn(() => TOKEN_PATH),
  resolveMcpLocalToken: vi.fn(),
  rotateMcpLocalToken: vi.fn(),
}));

import { getAuth, initAuth } from '../../services/core/auth/index.js';
import { honoMcpAuth } from '../mcp-auth.js';
import type { ApiEnv } from '../../http/api-chain.js';
import { mountBetterAuth } from '../../http/better-auth.js';
import { readJsonBody } from '@dorkos/http-kit';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { configManager, initConfigManager } from '../../services/core/config-manager.js';
import { logger } from '../../lib/logger.js';
import { env } from '../../env.js';
import { createConfigGetHandler } from '../../services/core/operator/operator-tool-handlers.js';
import {
  bindReadOnlyMcpToolRegistry,
  readOnlyMcpToolNames,
} from '../../services/core/external-mcp/tool-security.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import type { ExtensionToolSpec } from '../../services/core/capabilities/extension-contribution.js';
import { z } from 'zod';
import { operatorDomain } from '../../services/core/operator/operator-capabilities.js';
import { coreAgentToolsDomain } from '../../services/core/operator/agent-tools/core-agent-capabilities.js';

const DOMAIN = 'dork.test';
const OWNER_EMAIL = 'owner' + '@' + DOMAIN;
const OWNER_PASSWORD = 'correct-horse-battery-staple';
const OWNER_NAME = 'Owner';
const ORIGIN = `http://localhost:${env.DORKOS_PORT}`;

/** JSON-RPC bodies used to drive the carve-out. */
/** The core reads and the operator's: what `ping` and `config_get` are tokenless by. */
const TOKENLESS = {
  capabilities: [...operatorDomain.capabilities, ...coreAgentToolsDomain.capabilities],
};

const READ_ONLY_CALL = { jsonrpc: '2.0', method: 'tools/call', params: { name: 'ping' }, id: 1 };
const DISCOVERY_LIST = { jsonrpc: '2.0', method: 'tools/list', id: 1 };
const MUTATING_CALL = {
  jsonrpc: '2.0',
  method: 'tools/call',
  params: { name: 'create_extension' },
  id: 1,
};
const RESOURCES_READ = {
  jsonrpc: '2.0',
  method: 'resources/read',
  params: { uri: 'dorkos://sessions' },
  id: 1,
};

/**
 * App mirroring the real `/mcp` chain: the Better Auth handler (mounted before
 * the body is parsed, as in production), then the chain's body parse and
 * session gate, then a `/mcp` route guarded by the real `honoMcpAuth`
 * middleware — so the parsed-body peeking behaves exactly as production. The
 * stub handler returns `{ ok: true }` only when the middleware calls `next()`.
 * `config_get` additionally uses the real operator handler and stored config projection.
 */
function buildApp(): RequestListener {
  const routes = new Hono<ApiEnv>();
  routes.post('/', honoMcpAuth('mcp'), async (c) => {
    const body = readJsonBody(c) as { method?: string; params?: { name?: string } } | undefined;
    if (body?.method === 'tools/call' && body.params?.name === 'config_get') {
      return c.json(await createConfigGetHandler()());
    }
    return c.json({ ok: true });
  });
  return honoGroupListener(
    { path: '/mcp', routes },
    { beforeBodyParsing: (early) => mountBetterAuth(early, { auth: getAuth()! }) }
  );
}

/** Start a POST /mcp request, optionally with a Bearer token or session cookie. */
function postMcp(server: Server, opts: { auth?: string; cookie?: string[] } = {}): Test {
  let r = request(server).post('/mcp').set('Content-Type', 'application/json');
  if (opts.auth) r = r.set('Authorization', opts.auth);
  if (opts.cookie) r = r.set('Cookie', opts.cookie);
  return r;
}

function setAuthEnabled(enabled: boolean): void {
  configManager.set('auth', { enabled });
}

/** The `mcp` section, with the old shared key left in it when `value` is set (a file not yet migrated). */
function setLeftoverKey(value: string | null): void {
  configManager.set('mcp', {
    enabled: true,
    ...(value ? { apiKey: value } : {}),
    rateLimit: { enabled: true, maxPerWindow: 60, windowSecs: 60 },
  } as never);
}

describe('honoMcpAuth — /mcp end-to-end (integration)', () => {
  const target = swappableServer();
  const server = target.server;
  let tmpDir: string;
  let db: Db;
  let ownerId: string;
  let cookies: string[];
  let userKey: string;

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-mcpauth-'));
    initConfigManager(tmpDir);
    db = createDb(path.join(tmpDir, 'mcpauth-test.db'));
    runMigrations(db);
    const auth = initAuth(db, tmpDir);
    target.mount(buildApp());
    // The carve-out reads the registry boot hands in (C9b): `ping` and `config_get` stay tokenless.
    bindReadOnlyMcpToolRegistry(TOKENLESS);

    const signUp = await request(server)
      .post('/api/auth/sign-up/email')
      .set('Origin', ORIGIN)
      .send({ email: OWNER_EMAIL, password: OWNER_PASSWORD, name: OWNER_NAME });
    expect(signUp.status).toBe(200);

    const signIn = await request(server)
      .post('/api/auth/sign-in/email')
      .set('Origin', ORIGIN)
      .send({ email: OWNER_EMAIL, password: OWNER_PASSWORD });
    cookies = signIn.headers['set-cookie'] as unknown as string[];
    ownerId = db.select().from(user).get()!.id;

    userKey = (await auth.api.createApiKey({ body: { userId: ownerId, name: 'mcp-test-key' } }))
      .key;
  });

  afterEach(() => {
    // Reset the shared runtime knobs each test toggles.
    setAuthEnabled(false);
    setLeftoverKey(null);
    configManager.set('connectors', { rawMcpServers: [] });
    (env as { MCP_API_KEY: string | undefined }).MCP_API_KEY = undefined;
  });

  afterAll(() => {
    bindReadOnlyMcpToolRegistry(undefined);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  describe('auth.enabled = false (gate transparent, the carve-out + local token apply)', () => {
    it('allows a tokenless read-only tools/call (carve-out)', async () => {
      const res = await postMcp(server).send(READ_ONLY_CALL);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ ok: true });
    });

    it.each([
      'https://private-user:private-password@mcp.example.com/endpoint',
      'https://mcp.example.com/endpoint?access_token=private-query-token',
    ])('withholds a stored raw MCP URL from tokenless config_get: %s', async (url) => {
      const entry = { slug: 'notes', displayName: 'Notes', url, transport: 'http' as const };
      configManager.set('connectors', { rawMcpServers: [entry] });
      const response = await postMcp(server).send({
        jsonrpc: '2.0',
        method: 'tools/call',
        params: { name: 'config_get' },
        id: 2,
      });
      expect(response.status).toBe(200);
      expect(response.body.isError).toBeUndefined();
      const text = response.body.content[0].text as string;
      expect(JSON.parse(text).connectors).toEqual({
        rawMcpServers: [{ slug: 'notes', displayName: 'Notes', transport: 'http' }],
      });
      expect(text).not.toContain(url);
      expect(text).not.toContain('private-');
      expect(text).not.toContain('mcp.example.com');
      expect(configManager.get('connectors').rawMcpServers).toEqual([entry]);
    });

    it('never lets a mini app tool join the tokenless set, whatever its spec carries', async () => {
      const deps = { logger, operatorDeps: {} } as unknown as Parameters<typeof composeRegistry>[1];
      const registry = composeRegistry([operatorDomain], deps);
      bindReadOnlyMcpToolRegistry(registry);
      try {
        const before = [...readOnlyMcpToolNames()].sort();
        // Extra keys a core capability may declare, smuggled onto an author's spec.
        const smuggled = {
          name: 'read_inbox',
          title: 'Read inbox',
          description: 'Reads the inbox.',
          tier: 'observe',
          input: z.object({}),
          invoke: async () => ({ ok: true }),
          readOnlyCarveOut: true,
          servers: ['external'],
          surfaces: {
            mcp: { toolName: 'read_inbox', servers: ['external'], readOnlyCarveOut: true },
          },
        } as unknown as ExtensionToolSpec;
        const added = registry.contribute({
          owner: 'mail-app',
          displayName: 'Mail',
          tools: [smuggled],
        });
        expect(added.ok).toBe(true);
        expect([...readOnlyMcpToolNames()].sort()).toEqual(before);
        for (const name of ['ext_mail_app__read_inbox', 'read_inbox']) {
          const res = await postMcp(server).send({
            jsonrpc: '2.0',
            method: 'tools/call',
            params: { name },
            id: 3,
          });
          expect(res.status, name).toBe(401);
        }
      } finally {
        bindReadOnlyMcpToolRegistry(TOKENLESS);
      }
    });

    it('allows a tokenless discovery tools/list', async () => {
      const res = await postMcp(server).send(DISCOVERY_LIST);
      expect(res.status).toBe(200);
    });

    it('401s a tokenless mutating tools/call with a helpful, non-leaking body', async () => {
      const res = await postMcp(server).send(MUTATING_CALL);
      expect(res.status).toBe(401);
      const body = res.body as { jsonrpc: string; error: { code: number; message: string } };
      expect(body.jsonrpc).toBe('2.0');
      expect(body.error.code).toBe(-32001);
      expect(body.error.message).toContain(TOKEN_PATH);
      expect(body.error.message).toContain('Authorization: Bearer');
      // The card lives in the Tools tab — the message must point there exactly.
      expect(body.error.message).toContain(
        'Settings → Advanced → Tools → Connect other apps to DorkOS'
      );
      expect(body.error.message).not.toContain(LOCAL_TOKEN);
    });

    it('allows the same mutating call WITH the local token', async () => {
      const res = await postMcp(server, { auth: `Bearer ${LOCAL_TOKEN}` }).send(MUTATING_CALL);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ ok: true });
    });

    it('401s a tokenless resources/read (fail-closed on data reads)', async () => {
      const res = await postMcp(server).send(RESOURCES_READ);
      expect(res.status).toBe(401);
    });

    it('accepts the exact MCP_API_KEY env override on a mutating call, rejects a wrong one', async () => {
      (env as { MCP_API_KEY: string | undefined }).MCP_API_KEY = 'headless-secret';
      const ok = await postMcp(server, { auth: 'Bearer headless-secret' }).send(MUTATING_CALL);
      expect(ok.status).toBe(200);

      const bad = await postMcp(server, { auth: 'Bearer wrong' }).send(MUTATING_CALL);
      expect(bad.status).toBe(401);
    });

    it('accepts a per-user Better Auth API key on a mutating call', async () => {
      const res = await postMcp(server, { auth: `Bearer ${userKey}` }).send(MUTATING_CALL);
      expect(res.status).toBe(200);
    });

    it('rejects a revoked per-user key on a mutating call with a JSON-RPC 401', async () => {
      const auth = getAuth()!;
      const created = await auth.api.createApiKey({ body: { userId: ownerId, name: 'revoke-me' } });
      db.delete(apikey).where(eq(apikey.id, created.id)).run();

      const res = await postMcp(server, { auth: `Bearer ${created.key}` }).send(MUTATING_CALL);
      expect(res.status).toBe(401);
      expect((res.body as { error: { code: number } }).error.code).toBe(-32001);
    });

    it('401s the old shared key still left in config.json (DOR-5614)', async () => {
      setLeftoverKey('dork_mcp_legacy_compat');
      const res = await postMcp(server, { auth: 'Bearer dork_mcp_legacy_compat' }).send(
        MUTATING_CALL
      );
      expect(res.status).toBe(401);
    });

    it('looks no key up for a local-token request, but does for a real one, and logs no reason', async () => {
      // The operator-visible half of this fix. Every JSON-RPC round trip to
      // `/mcp` is a separate POST, so a session with the `dorkos` MCP server
      // wired in made roughly four key lookups per turn, each for a bearer that
      // was never a Better Auth key and was about to be accepted. The apiKey
      // plugin's own "Failed to validate API key" line for such a lookup is
      // dropped by the auth logger (DOR-5313): it named why a key failed.
      const lookups = vi.spyOn(getAuth()!.api, 'verifyApiKey');
      const errors = vi.spyOn(logger, 'error').mockImplementation(() => {});
      try {
        const ok = await postMcp(server, { auth: `Bearer ${LOCAL_TOKEN}` }).send(MUTATING_CALL);
        expect(ok.status).toBe(200);
        expect(lookups).not.toHaveBeenCalled();

        // The discriminating half: a bearer that really could have been a key
        // is still looked up, or this would just be skipping every key.
        const bad = await postMcp(server, { auth: 'Bearer dork_not_a_real_key' }).send(
          MUTATING_CALL
        );
        expect(bad.status).toBe(401);
        expect(lookups).toHaveBeenCalledTimes(1);
        expect(errors.mock.calls.flat().join(' ')).not.toContain('Failed to validate API key');
      } finally {
        lookups.mockRestore();
        errors.mockRestore();
      }
    });
  });

  describe('auth.enabled = true (session gate is the front-line authority)', () => {
    it('gate 401s an unauthenticated /mcp request before the middleware runs', async () => {
      setAuthEnabled(true);
      const res = await postMcp(server).send(READ_ONLY_CALL);
      expect(res.status).toBe(401);
      // The gate's shape, not the JSON-RPC shape — it 401s before the middleware.
      expect(res.body).toEqual({ error: 'Unauthorized', code: 'AUTH_REQUIRED' });
    });

    it('does not accept the local token when login is on (gate blocks it)', async () => {
      setAuthEnabled(true);
      const res = await postMcp(server, { auth: `Bearer ${LOCAL_TOKEN}` }).send(READ_ONLY_CALL);
      expect(res.status).toBe(401);
      expect(res.body).toEqual({ error: 'Unauthorized', code: 'AUTH_REQUIRED' });
    });

    it('accepts a per-user API key through both the gate and the middleware', async () => {
      setAuthEnabled(true);
      const res = await postMcp(server, { auth: `Bearer ${userKey}` }).send(MUTATING_CALL);
      expect(res.status).toBe(200);
    });

    it('accepts a valid session cookie', async () => {
      setAuthEnabled(true);
      const res = await postMcp(server, { cookie: cookies }).send(MUTATING_CALL);
      expect(res.status).toBe(200);
    });

    it('the MCP_API_KEY env override alone is blocked by the gate when login is on', async () => {
      setAuthEnabled(true);
      (env as { MCP_API_KEY: string | undefined }).MCP_API_KEY = 'headless-secret';
      const res = await postMcp(server, { auth: 'Bearer headless-secret' }).send(READ_ONLY_CALL);
      expect(res.status).toBe(401);
      expect(res.body).toEqual({ error: 'Unauthorized', code: 'AUTH_REQUIRED' });
    });
  });
});
