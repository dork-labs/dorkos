/**
 * An agent's files, for a key with `own` reach (spec `send-to-an-agent` §8.7,
 * DOR-5325), through the real `/api` chain and the real route with a key the
 * session gate verifies: the person's only. The person and a key with `all`
 * reach still write them.
 */
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PROGRAM_LEVELS } from '@dorkos/shared/program-schemas';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { useProgramKeys } from '../../http/__tests__/program-keys.js';
import { initBoundary } from '../../lib/boundary.js';
import { installPrograms } from '../../lib/program-reach/__tests__/program-fixture.js';
import { installProgramReach } from '../../lib/program-reach/program-reach.js';
import { setAgentHomeRegistry } from '../../services/core/agent-identity/agent-home.js';
import { configManager, initConfigManager } from '../../services/core/config-manager.js';
import { markIngress, type RequestIngress } from '../../services/core/remote/ingress-mark.js';
import { createAgentsRoutes } from '../agents.js';

const target = swappableServer();
useProgramKeys([
  { bearer: 'made-up-own', keyId: 'key-own', userId: 'owner-1' },
  { bearer: 'made-up-own-full', keyId: 'key-own-full', userId: 'owner-1' },
  { bearer: 'made-up-all', keyId: 'key-all', userId: 'owner-1' },
]);
const own = { Authorization: 'Bearer made-up-own' };
const ownFull = { Authorization: 'Bearer made-up-own-full' };
const all = { Authorization: 'Bearer made-up-all' };
const BEFORE = 'made-up memory';
const AFTER = 'made-up new memory';
let home: string;
let memory: string;
/** Which listener the next request comes in on. */
let via: RequestIngress = 'direct';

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
beforeEach(() => {
  via = 'direct';
  installPrograms([
    { id: 'key-own', row: { reach: 'own' } },
    {
      id: 'key-own-full',
      row: { reach: 'own', levelJson: JSON.stringify(PROGRAM_LEVELS['Full autonomy']) },
    },
    { id: 'key-all', row: { reach: 'all' } },
  ]);
  mkdirSync(path.join(home, '.dork'), { recursive: true });
  memory = path.join(home, '.dork', 'MEMORY.md');
  writeFileSync(memory, BEFORE);
  writeFileSync(
    path.join(home, '.dork', 'agent.json'),
    JSON.stringify({
      id: '01J00000000000000000000001',
      name: 'made-up-agent',
      runtime: 'claude-code',
      registeredAt: '2026-01-01T00:00:00.000Z',
      registeredBy: 'test',
    })
  );
  const listener = honoGroupListener({ path: '/api/agents', routes: createAgentsRoutes() });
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

const write = (headers: Record<string, string> = {}) =>
  request(target.server)
    .patch(`/api/agents/current?path=${encodeURIComponent(home)}`)
    .set(headers)
    .send({ memoryContent: AFTER });

describe.each([false, true])('an agent’s files, login on: %s', (login) => {
  beforeEach(() => configManager.set('auth', { enabled: login }));

  it.each(['direct', 'own-tunnel', 'managed'] as const)(
    'are the person’s only for a key with own reach, at any level: %s',
    async (ingress) => {
      via = ingress;
      for (const key of [own, ownFull]) {
        const refused = await write(key);
        expect(refused.status).toBe(403);
        expect(refused.body.code).toBe('person_only');
      }
      expect(readFileSync(memory, 'utf8')).toBe(BEFORE);
    }
  );

  it('stay open to a key with all reach', async () => {
    expect((await write(all)).status).toBe(200);
    expect(readFileSync(memory, 'utf8')).toContain(AFTER);
  });
});

it('stay open to the person', async () => {
  configManager.set('auth', { enabled: false });
  const kept = await write();
  expect(kept.status, JSON.stringify(kept.body)).toBe(200);
  expect(readFileSync(memory, 'utf8')).toContain(AFTER);
});
