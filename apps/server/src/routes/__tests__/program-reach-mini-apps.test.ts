/**
 * Mini app decisions and saved data, for a key with `own` reach (spec
 * `send-to-an-agent` §8.7, DOR-5325), through the real `/api` chain with a key
 * the session gate verifies: the person's only. The person and a key with
 * `all` reach keep both.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { useProgramKeys } from '../../http/__tests__/program-keys.js';
import { chatDoorOf } from '../../lib/program-reach/chat-doors.js';
import { installPrograms } from '../../lib/program-reach/__tests__/program-fixture.js';
import { installProgramReach } from '../../lib/program-reach/program-reach.js';
import { configManager, initConfigManager } from '../../services/core/config-manager.js';
import {
  createInboxFixture,
  shipDecision,
  type InboxFixture,
} from '../../services/extensions/inbox/__tests__/inbox-fixture.js';
import { extensionDoorRoutes } from '../../services/extensions/http-capabilities/__tests__/extension-doors-fixture.js';
import { createExtensionsRoutes } from '../extensions.js';

const target = swappableServer();
useProgramKeys([
  { bearer: 'made-up-own', keyId: 'key-own', userId: 'owner-1' },
  { bearer: 'made-up-all', keyId: 'key-all', userId: 'owner-1' },
]);
const own = { Authorization: 'Bearer made-up-own' };
const all = { Authorization: 'Bearer made-up-all' };
const WORDS = 'made-up question';
let home: string;
let fixture: InboxFixture;

beforeAll(() => {
  home = mkdtempSync(path.join(os.tmpdir(), 'program-reach-mini-apps-'));
  initConfigManager(path.join(home, 'config'));
});
beforeEach(async () => {
  installPrograms([
    { id: 'key-own', row: { reach: 'own' } },
    { id: 'key-all', row: { reach: 'all' } },
  ]);
  fixture = createInboxFixture({ dorkHome: home });
  fixture.inbox.markRunning('flow', 'Flow');
  await fixture.inbox.raise('flow', 'Flow', shipDecision({ title: WORDS }));
  const manifest = { id: 'flow', name: 'Flow', version: '1.0.0' };
  const manager = {
    get: (id: string) => (id === 'flow' ? { id, scope: 'global', manifest } : undefined),
    getServerHandler: () => null,
    listPublic: () => [],
  };
  mkdirSync(path.join(home, 'extension-data/flow'), { recursive: true });
  for (const file of ['data.json', 'prefs.json']) {
    writeFileSync(path.join(home, 'extension-data/flow', file), JSON.stringify({ note: WORDS }));
  }
  target.mount(
    honoGroupListener([
      // The open decisions and reading saved data are on the capability mount (DOR-4978).
      { path: '/', routes: extensionDoorRoutes(manager as never, { dorkHome: home }) },
      {
        path: '/api/extensions',
        routes: createExtensionsRoutes({ manager, dorkHome: home, getCwd: () => null } as never),
      },
    ])
  );
});
afterEach(() => {
  fixture.inbox.stop();
  fixture.close();
  installProgramReach(null);
});
afterAll(() => rmSync(home, { recursive: true, force: true }));

const DOORS = [
  '/api/extension-decisions',
  '/api/extensions/flow/data',
  '/api/extensions/flow/prefs',
];
const read = (url: string, headers: Record<string, string> = {}) =>
  request(target.server).get(url).set(headers);

describe.each([false, true])('a mini app’s decisions and data, login on: %s', (login) => {
  beforeEach(() => configManager.set('auth', { enabled: login }));

  it.each(DOORS)('%s is the person’s only for a key with own reach', async (url) => {
    const refused = await read(url, own);
    expect(refused.status).toBe(403);
    expect(JSON.stringify(refused.body)).not.toContain(WORDS);
    const kept = await read(url, all);
    expect(kept.status).toBe(200);
    expect(JSON.stringify(kept.body)).toContain(WORDS);
  });
});

it.each([
  ['extensions.list_inbox_decisions', {}],
  ['extensions.get_data', { id: 'flow' }],
  ['extensions.get_prefs', { id: 'flow' }],
])('%s is refused by id to a key with own reach too', async (id, input) => {
  const ask = (headers: Record<string, string>) =>
    request(target.server).post(`/api/capabilities/${id}/invoke`).set(headers).send(input);
  const refused = await ask(own);
  expect(refused.status).toBe(403);
  expect(JSON.stringify(refused.body)).not.toContain(WORDS);
  const kept = await ask(all);
  expect(kept.status).toBe(200);
  expect(JSON.stringify(kept.body)).toContain(WORDS);
});

it.each(DOORS)('%s stays open to the person', async (url) => {
  configManager.set('auth', { enabled: false });
  expect((await read(url)).status).toBe(200);
});

it('answers what an agent is told as the person’s', () => {
  for (const url of ['/api/agent-instructions', '/api/agents/agent-1/instructions']) {
    expect(chatDoorOf('GET', url)?.answer, url).toBe('person');
  }
});
