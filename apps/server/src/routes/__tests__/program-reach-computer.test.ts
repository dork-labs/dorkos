/**
 * This computer's files and shells, for a key with `own` reach (spec
 * `send-to-an-agent` §8.7, DOR-5325), through the real `/api` chain with a key
 * the session gate verifies: the person's only, by whole trees. The person and
 * a key with `all` reach at Full autonomy keep both.
 */
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { PROGRAM_LEVELS } from '@dorkos/shared/program-schemas';
import { capabilityGroup } from '../../http/__tests__/capability-group.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { useProgramKeys } from '../../http/__tests__/program-keys.js';
import { initBoundary } from '../../lib/boundary.js';
import { chatDoorOf } from '../../lib/program-reach/chat-doors.js';
import { installPrograms } from '../../lib/program-reach/__tests__/program-fixture.js';
import { installProgramReach } from '../../lib/program-reach/program-reach.js';
import { configManager, initConfigManager } from '../../services/core/config-manager.js';
import { filesDomain } from '../../services/core/directory/file-capabilities.js';
import { terminalDomain } from '../../services/core/runtime-doors/terminal/terminal-capabilities.js';
import { terminalDoors } from '../../startup/steps/capability-wiring/route-door-deps.js';

const target = swappableServer();
useProgramKeys([
  { bearer: 'made-up-own', keyId: 'key-own', userId: 'owner-1' },
  { bearer: 'made-up-all', keyId: 'key-all', userId: 'owner-1' },
]);
const own = { Authorization: 'Bearer made-up-own' };
const all = { Authorization: 'Bearer made-up-all' };
const WORDS = 'made-up words';
const create = vi.fn(async () => 'term-1');
let home: string;

beforeAll(async () => {
  home = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'program-reach-computer-')));
  writeFileSync(path.join(home, 'note.txt'), WORDS);
  initConfigManager(path.join(home, '.dork'));
  await initBoundary(home);
});
beforeEach(() => {
  create.mockClear();
  installPrograms([
    { id: 'key-own', row: { reach: 'own' } },
    {
      id: 'key-all',
      row: { reach: 'all', levelJson: JSON.stringify(PROGRAM_LEVELS['Full autonomy']) },
    },
  ]);
  target.mount(
    honoGroupListener([
      capabilityGroup(terminalDomain, {
        terminalDoorDeps: terminalDoors({ create, destroy: vi.fn() }),
      }),
      capabilityGroup(filesDomain),
    ])
  );
});
afterEach(() => installProgramReach(null));
afterAll(() => rmSync(home, { recursive: true, force: true }));

const read = (headers: Record<string, string>) =>
  request(target.server)
    .get('/api/files/content')
    .query({ cwd: home, path: 'note.txt' })
    .set(headers);
const shell = (headers: Record<string, string>) =>
  request(target.server).post('/api/terminal').send({ cwd: home }).set(headers);

describe.each([false, true])('this computer’s files and shells, login on: %s', (login) => {
  beforeEach(() => configManager.set('auth', { enabled: login }));

  it('are the person’s only for a key with own reach', async () => {
    const file = await read(own);
    expect(file.status).toBe(403);
    expect(JSON.stringify(file.body)).not.toContain(WORDS);
    expect((await shell(own)).status).toBe(403);
    expect(create).not.toHaveBeenCalled();
  });

  it('stay open to a key with all reach at Full autonomy', async () => {
    expect((await read(all)).body).toMatchObject({ content: WORDS });
    expect((await shell(all)).status).toBe(201);
  });
});

it('stay open to the person', async () => {
  configManager.set('auth', { enabled: false });
  expect((await read({})).body).toMatchObject({ content: WORDS });
  expect((await shell({})).status).toBe(201);
});

it('answers a path nobody has added yet, under each tree', () => {
  for (const tree of ['files', 'uploads', 'diff', 'git', 'directory', 'workspaces', 'terminal']) {
    expect(chatDoorOf('GET', `/api/${tree}/a-new-door/x`)?.answer, tree).toBe('person');
  }
});
