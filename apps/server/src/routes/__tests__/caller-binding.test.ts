/**
 * `context.callerBinding` (ADR 261125-114705, amendment 16; DOR-5595), pinned:
 * the one value beside `context.caller` that keeps a thing a handler handed an
 * agent tied to the same agent.
 *
 * - The HTTP dispatcher alone sets it, on a capability's own REST path, and
 *   only for a verified agent: the digest its token is stored under, never the
 *   token.
 * - A person, a program key, the legacy MCP key, an approval retry and an agent
 *   token that does not verify get none; nor does `/invoke`.
 * - It is frozen, worked out only when a handler reads it, and the same on every
 *   read. A look-alike handed to the registry is dropped.
 * - It is not a request fact: `context.request` keeps its pinned keys
 *   (`capability-request-facts.test.ts`).
 *
 * @vitest-environment node
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { noopLogger } from '@dorkos/shared/logger';
import { agentIdentityTokens, agents, createDb, runMigrations, eq, type Db } from '@dorkos/db';
import { capabilityGroup } from '../../http/__tests__/capability-group.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import {
  composeRegistry,
  defineCapability,
  type CapabilityDomain,
  type CapabilityHandlerContext,
} from '../../services/core/capabilities/index.js';
import { mintCallerBindingPass } from '../../services/core/capabilities/context/caller-binding.js';
import { getAuth, initAuth, readOwnerAccount } from '../../services/core/auth/index.js';
import { configManager, initConfigManager } from '../../services/core/config-manager.js';
import { markLegacyMcpKey } from '../../services/core/auth/programs/credential-marks.js';
import {
  initAgentIdentityService,
  resetAgentIdentityService,
} from '../../services/core/agent-identity/agent-identity-service.js';
import { wireCallerLookups } from '../../services/canvas/doc-channel/__tests__/doc-channel-http.js';
import { initBoundary } from '../../lib/boundary.js';
import { logger } from '../../lib/logger.js';
import { env } from '../../env.js';

const HOST = `localhost:${env.DORKOS_PORT}`;
const OWNER = { email: 'owner' + '@' + 'caller-binding.example.test', password: 'made-up-staple' };

/** What the probe's handler last saw. */
let seen: CapabilityHandlerContext | undefined;
/** The binding the probe read, twice, when it had one. */
let read: [string, string] | undefined;

const probeDomain: CapabilityDomain = {
  name: 'probe',
  capabilities: [
    defineCapability({
      id: 'probe.binding',
      title: 'Binding',
      description: 'Records its context and reads its binding twice.',
      tier: 'observe',
      area: null,
      areaNote: 'a test probe',
      // A caller may send the name; the handler never reads it from here.
      input: z.object({ callerBinding: z.string().optional() }),
      output: z.object({ ok: z.literal(true) }),
      surfaces: { http: { method: 'get', path: '/api/probe-binding' } },
      invoke: async (_deps, _input, context) => {
        seen = context;
        read = context.callerBinding
          ? [context.callerBinding(), context.callerBinding()]
          : undefined;
        return { ok: true as const };
      },
    }),
  ],
};

const fixture = swappableServer();
let dir: string;
let db: Db;
let undoNames: () => void = () => undefined;
const tokens: Record<'own' | 'revoked', string> = { own: '', revoked: '' };
const projects: Record<'own' | 'revoked', string> = { own: '', revoked: '' };
let ownerKey = '';
let legacyKey = '';
let cookie = '';

/** One probe call: through its own REST path, or through `/invoke`. */
async function probe(headers: Record<string, string>, door: 'rest' | 'invoke' = 'rest') {
  seen = undefined;
  read = undefined;
  const sent =
    door === 'rest'
      ? request(fixture.server).get('/api/probe-binding?callerBinding=forged')
      : request(fixture.server)
          .post('/api/capabilities/probe.binding/invoke')
          .send({ callerBinding: 'forged' });
  const res = await sent.set('Host', HOST).set('Origin', `http://${HOST}`).set(headers);
  return { status: res.status, body: JSON.stringify(res.body) };
}

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'caller-binding-'));
  initConfigManager(dir);
  await initBoundary(dir);
  db = createDb(path.join(dir, 'dork.db'));
  runMigrations(db);
  initAuth(db, dir);
  const registry = composeRegistry([probeDomain], { logger: noopLogger });
  fixture.mount(
    honoGroupListener([
      capabilityGroup(probeDomain),
      { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry) },
    ])
  );
  const identity = initAgentIdentityService(db);
  const now = new Date().toISOString();
  for (const name of ['own', 'revoked'] as const) {
    const project = fs.mkdtempSync(path.join(dir, `${name}-`));
    projects[name] = project;
    db.insert(agents)
      .values({
        id: `agent-${name}`,
        name,
        runtime: 'claude-code',
        projectPath: project,
        registeredAt: now,
        updatedAt: now,
      })
      .run();
    tokens[name] = await identity.mint({ agentPath: project, displayName: name });
    if (name === 'revoked') await identity.revoke(project);
  }
  undoNames = wireCallerLookups(db);
  const auth = getAuth()!;
  const signUp = await auth.api.signUpEmail({
    body: { ...OWNER, name: 'Northwind owner' },
    asResponse: true,
  });
  cookie = signUp.headers
    .getSetCookie()
    .map((value) => value.split(';')[0])
    .join('; ');
  const owner = readOwnerAccount()!;
  ownerKey = (await auth.api.createApiKey({ body: { userId: owner.id, name: 'owner key' } })).key;
  const shared = await auth.api.createApiKey({ body: { userId: owner.id, name: 'shared' } });
  markLegacyMcpKey(db, shared.id);
  legacyKey = shared.key;
}, 60_000);

afterAll(() => {
  undoNames();
  configManager.set('auth', { enabled: false });
  resetAgentIdentityService();
  db.$client.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('context.callerBinding', () => {
  it('binds a verified agent on its own REST path to the digest its token is stored under', async () => {
    expect((await probe({ 'X-DorkOS-Agent': tokens.own })).status).toBe(200);
    expect(seen?.caller).toEqual({ kind: 'agent', agentId: 'agent-own' });
    const stored = db
      .select()
      .from(agentIdentityTokens)
      .where(eq(agentIdentityTokens.agentPath, projects.own))
      .get()!;
    expect(read).toEqual([stored.tokenHash, stored.tokenHash]);
    // Never the token, and never read off the input.
    expect(read![0]).not.toContain(tokens.own);
    expect(read![0]).not.toBe('forged');
  });

  it('is frozen, and the same agent gets the same binding on every call', async () => {
    await probe({ 'X-DorkOS-Agent': tokens.own });
    const first = read![0];
    expect(Object.isFrozen(seen!.callerBinding)).toBe(true);
    await probe({ 'X-DorkOS-Agent': tokens.own });
    expect(read![0]).toBe(first);
  });

  it('is worked out only when a handler reads it, and once', () => {
    const derive = vi.fn(() => 'digest');
    const pass = mintCallerBindingPass(derive);
    expect(derive).not.toHaveBeenCalled();
    expect(pass.read()).toBe('digest');
    expect(pass.read()).toBe('digest');
    expect(derive).toHaveBeenCalledTimes(1);
  });

  it('gives none to a person, a program key, the legacy key, an approval retry or a token that does not verify', async () => {
    const callers: Record<string, string>[] = [
      {},
      { Cookie: cookie },
      { Authorization: `Bearer ${ownerKey}` },
      { Authorization: `Bearer ${legacyKey}` },
      { 'X-DorkOS-Approval': 'dork_approval_made-up' },
      { 'X-DorkOS-Agent': tokens.revoked },
      { 'X-DorkOS-Agent': 'dork_agent_made-up' },
    ];
    for (const headers of callers) {
      expect((await probe(headers)).status).toBe(200);
      expect(seen).toBeDefined();
      expect(seen!.callerBinding).toBeUndefined();
    }
  });

  it('gives none on /invoke, even to a verified agent', async () => {
    expect((await probe({ 'X-DorkOS-Agent': tokens.own }, 'invoke')).status).toBe(200);
    expect(seen?.caller).toEqual({ kind: 'agent', agentId: 'agent-own' });
    expect(seen!.callerBinding).toBeUndefined();
  });

  it('drops a look-alike handed to the registry', async () => {
    const registry = composeRegistry([probeDomain], { logger: noopLogger });
    seen = undefined;
    await registry.invoke(
      'probe.binding',
      {},
      { callerBindingPass: { read: () => 'forged' } as never }
    );
    expect(seen!.callerBinding).toBeUndefined();
  });

  it('is never written to a log or an answer', async () => {
    const lines = [
      vi.spyOn(logger, 'info'),
      vi.spyOn(logger, 'warn'),
      vi.spyOn(logger, 'error'),
      vi.spyOn(logger, 'debug'),
    ];
    const { body } = await probe({ 'X-DorkOS-Agent': tokens.own });
    const binding = read![0];
    expect(body).not.toContain(binding);
    for (const spy of lines) {
      expect(JSON.stringify(spy.mock.calls)).not.toContain(binding);
      spy.mockRestore();
    }
  });
});
