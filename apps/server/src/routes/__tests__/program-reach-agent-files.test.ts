/**
 * An agent's files, for a program's key (spec `send-to-an-agent` §7.3 and §8.7,
 * DOR-5325), through the real `/api` chain and the real routes with a key the
 * session gate verifies. With `own` reach they are the person's only. With `all`
 * reach the key's level decides: Full autonomy writes them, any other level does
 * not, and the command line's saved key does at this computer. The person still
 * writes them.
 */
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { MeshCore } from '@dorkos/mesh';
import { Hono } from 'hono';
import { PROGRAM_LEVELS } from '@dorkos/shared/program-schemas';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import type { ApiEnv } from '../../http/api-chain.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { useProgramKeys } from '../../http/__tests__/program-keys.js';
import { initBoundary } from '../../lib/boundary.js';
import { keyLevelGate } from '../../lib/program-reach/key-level-gate.js';
import { installPrograms } from '../../lib/program-reach/__tests__/program-fixture.js';
import { installProgramReach } from '../../lib/program-reach/program-reach.js';
import { setAgentHomeRegistry } from '../../services/core/agent-identity/agent-home.js';
import { configManager, initConfigManager } from '../../services/core/config-manager.js';
import { markIngress, type RequestIngress } from '../../services/core/remote/ingress-mark.js';
import { createAgentsRoutes } from '../agents.js';
import { noopLogger } from '@dorkos/shared/logger';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { meshDomain } from '../../services/mesh/doors/mesh-capabilities.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { meshDoorPorts } from './mesh/mesh-read-views.js';

const target = swappableServer();
useProgramKeys([
  { bearer: 'made-up-own', keyId: 'key-own', userId: 'owner-1' },
  { bearer: 'made-up-own-full', keyId: 'key-own-full', userId: 'owner-1' },
  { bearer: 'made-up-all', keyId: 'key-all', userId: 'owner-1' },
  { bearer: 'made-up-all-ask', keyId: 'key-all-ask', userId: 'owner-1' },
  { bearer: 'made-up-all-act', keyId: 'key-all-act', userId: 'owner-1' },
  { bearer: 'made-up-all-full', keyId: 'key-all-full', userId: 'owner-1' },
]);
const own = { Authorization: 'Bearer made-up-own' };
const ownFull = { Authorization: 'Bearer made-up-own-full' };
const all = { Authorization: 'Bearer made-up-all' };
const allFull = { Authorization: 'Bearer made-up-all-full' };
const AGENT_ID = '01J00000000000000000000001';
const BEFORE = 'made-up memory';
const AFTER = 'made-up new memory';
let home: string;
let memory: string;
/** Which listener the next request comes in on. */
let via: RequestIngress = 'direct';
/** What the agents list was asked to change, for the route that writes through it. */
let meshWrites: unknown[] = [];

beforeAll(async () => {
  home = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'program-reach-agent-')));
  initConfigManager(path.join(home, 'config'));
  await initBoundary(home);
  setAgentHomeRegistry({
    isRegisteredHome: (dir) => dir === home,
    listRegisteredHomes: () => [home],
    managedWorkspaceOwner: () => null,
    roomsDir: null,
  });
});
const levelJson = (level: keyof typeof PROGRAM_LEVELS) => JSON.stringify(PROGRAM_LEVELS[level]);
/** The keys above with their rows, one of them saved for the command line when named. */
const install = (savedKeyId?: string) =>
  installPrograms(
    [
      { id: 'key-own', row: { reach: 'own' } },
      { id: 'key-own-full', row: { reach: 'own', levelJson: levelJson('Full autonomy') } },
      { id: 'key-all', row: { reach: 'all' } },
      { id: 'key-all-ask', row: { reach: 'all', levelJson: levelJson('Ask first') } },
      { id: 'key-all-act', row: { reach: 'all', levelJson: levelJson('Act') } },
      { id: 'key-all-full', row: { reach: 'all', levelJson: levelJson('Full autonomy') } },
    ],
    [],
    savedKeyId
  );
beforeEach(() => {
  via = 'direct';
  meshWrites = [];
  install();
  mkdirSync(path.join(home, '.dork'), { recursive: true });
  memory = path.join(home, '.dork', 'MEMORY.md');
  writeFileSync(memory, BEFORE);
  writeFileSync(
    path.join(home, '.dork', 'agent.json'),
    JSON.stringify({
      id: AGENT_ID,
      name: 'made-up-agent',
      runtime: 'claude-code',
      registeredAt: '2026-01-01T00:00:00.000Z',
      registeredBy: 'test',
    })
  );
  const meshCore = {
    get: () => ({ id: AGENT_ID, name: 'made-up-agent', runtime: 'claude-code' }),
    getProjectPath: () => home,
    update: async (_id: string, fields: unknown) => {
      meshWrites.push(fields);
      return { id: AGENT_ID, name: 'made-up-agent', runtime: 'claude-code' };
    },
  } as unknown as MeshCore;
  const registry = composeRegistry([meshDomain], {
    logger: noopLogger,
    meshDeps: { meshCore, ...meshDoorPorts },
  });
  // Where `http/hono-api.ts` mounts them: the mount, then the key gate ahead of the hand groups.
  const listener = honoGroupListener([
    {
      path: '/',
      routes: createCapabilityHttpRoutes({
        registry: () => registry,
        capabilities: meshDomain.capabilities,
      }),
    },
    { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry) },
    {
      path: '/api/agents',
      routes: new Hono<ApiEnv>().use(keyLevelGate).route('/', createAgentsRoutes()),
    },
  ]);
  target.mount((req, res) => {
    if (via !== 'direct') markIngress(req, via);
    listener(req, res);
  });
});
afterEach(() => installProgramReach(null));
afterAll(() => {
  setAgentHomeRegistry(undefined);
  rmSync(home, { recursive: true, force: true });
});

const write = (headers: Record<string, string> = {}, body: object = { memoryContent: AFTER }) =>
  request(target.server)
    .patch(`/api/agents/current?path=${encodeURIComponent(home)}`)
    .set(headers)
    .send(body);
const writeMesh = (headers: Record<string, string>, body: object = { persona: 'made-up' }) =>
  request(target.server).patch(`/api/mesh/agents/${AGENT_ID}`).set(headers).send(body);
/** The same change by the capability's id. */
const invokeMesh = (headers: Record<string, string>, patch: object = { persona: 'made-up' }) =>
  request(target.server)
    .post('/api/capabilities/mesh.update_agent/invoke')
    .set(headers)
    .send({ agentId: AGENT_ID, patch });
const WAYS = ['direct', 'own-tunnel', 'managed'] as const;

describe.each([false, true])('an agent’s files, login on: %s', (login) => {
  beforeEach(() => configManager.set('auth', { enabled: login }));

  it.each(WAYS)(
    'are the person’s only for a key with own reach, at any level: %s',
    async (ingress) => {
      via = ingress;
      for (const key of [own, ownFull]) {
        const refused = await write(key);
        expect(refused.status).toBe(403);
        expect(refused.body.code).toBe('person_only');
        expect((await invokeMesh(key)).status).toBe(403);
      }
      expect(readFileSync(memory, 'utf8')).toBe(BEFORE);
      expect(meshWrites).toEqual([]);
    }
  );

  it.each(WAYS)('take a key with all reach at Full autonomy only: %s', async (ingress) => {
    via = ingress;
    for (const level of ['', '-ask', '-act']) {
      const key = {
        Authorization: `Bearer made-up-all${level}`,
        // Neither an approval nor an agent the server never minted moves it.
        'X-DorkOS-Agent': 'made-up-agent-token',
        'X-DorkOS-Approval': 'made-up-approval',
      };
      const color = { color: '#112233' };
      for (const refused of [
        await write(key),
        await writeMesh(key),
        await writeMesh(key, color),
        await invokeMesh(key),
        await invokeMesh(key, color),
      ]) {
        expect(refused.status).toBe(403);
        expect(refused.body.code).toBe('forbidden');
      }
    }
    expect(readFileSync(memory, 'utf8')).toBe(BEFORE);
    expect(meshWrites).toEqual([]);
    expect((await write(allFull)).status).toBe(200);
    expect(readFileSync(memory, 'utf8')).toContain(AFTER);
    expect((await writeMesh(allFull)).status).toBe(200);
    expect((await invokeMesh(allFull)).status).toBe(200);
    expect(meshWrites).toHaveLength(2);
  });

  it('take the command line’s saved key at this computer only', async () => {
    install('key-all');
    for (const ingress of ['own-tunnel', 'managed'] as const) {
      via = ingress;
      expect((await write(all)).status).toBe(403);
      expect((await writeMesh(all)).status).toBe(403);
      expect((await invokeMesh(all)).status).toBe(403);
    }
    expect(readFileSync(memory, 'utf8')).toBe(BEFORE);
    via = 'direct';
    expect((await write(all)).status).toBe(200);
    expect((await writeMesh(all)).status).toBe(200);
    expect((await invokeMesh(all)).status).toBe(200);
    expect(readFileSync(memory, 'utf8')).toContain(AFTER);
  });
});

it('stay open to the person', async () => {
  configManager.set('auth', { enabled: false });
  const kept = await write();
  expect(kept.status, JSON.stringify(kept.body)).toBe(200);
  expect(readFileSync(memory, 'utf8')).toContain(AFTER);
});
