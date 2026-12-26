/**
 * Who may reword, move or remove a message waiting in a chat: the person, and
 * an agent with no limits in its own chat. Every other caller sends a message
 * of its own, which carries that caller's level and marks.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { createTestDb } from '@dorkos/test-utils/db';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import type { ApiEnv } from '../../http/api-chain.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { PROGRAM_LEVELS } from '@dorkos/shared/program-schemas';
import { installProgramReach } from '../../lib/program-reach/program-reach.js';
import { installPrograms, keyUser } from '../../lib/program-reach/__tests__/program-fixture.js';
import {
  clearTestHomes,
  registerTestHomes,
} from '../../services/core/agent-identity/__tests__/agent-home-fixture.js';
import type { AgentIdentity } from '../../services/core/agent-identity/index.js';
import type { RequestUser } from '../../services/core/auth/session-gate.js';
import { initConfigManager } from '../../services/core/config-manager.js';
import { runtimeRegistry } from '../../services/core/runtime-registry.js';
import {
  MessageQueueStore,
  setMessageQueueStore,
} from '../../services/session/message-queue-store.js';
import { registerClaudeCodeFacts } from '../../startup/register-claude-code-facts.js';
import { registerSessionQueueRoutes } from '../session-queue-handler.js';

// Unregistered, the protected-folder rule refuses every folder.
registerClaudeCodeFacts();

const CHAT = '00000000-0000-4000-8000-0000000000ce';
const site = swappableServer();
const as: { user?: RequestUser; identity?: AgentIdentity } = {};
let root: string;
let home: string;
let shared: string;
let store: MessageQueueStore;
let first: string;
let second: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'dorkos-queue-callers-')));
  home = join(root, 'juno');
  shared = join(root, 'shared');
  for (const dir of [home, shared]) mkdirSync(dir);
  initConfigManager(join(root, 'data'));
  registerTestHomes([home]);
  installPrograms([
    { id: 'no-level', row: { reach: 'all' } },
    {
      id: 'full',
      row: { reach: 'all', levelJson: JSON.stringify(PROGRAM_LEVELS['Full autonomy']) },
    },
  ]);
  store = new MessageQueueStore(createTestDb());
  setMessageQueueStore(store);
  const waiting = (content: string) =>
    store.enqueue({ sessionId: CHAT, content, clientId: 'window-1' }).id;
  first = waiting('Draft the release notes.');
  second = waiting('Then check the links.');
  delete as.user;
  delete as.identity;
  const routes = new Hono<ApiEnv>();
  registerSessionQueueRoutes(routes, undefined);
  site.mount(
    honoGroupListener(
      { path: '/api/sessions', routes },
      {
        before: async (c, next) => {
          if (as.user) c.set('user', as.user);
          if (as.identity) c.set('agentIdentity', as.identity);
          await next();
        },
      }
    )
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  setMessageQueueStore(undefined);
  installProgramReach(null);
  clearTestHomes();
  rmSync(root, { recursive: true, force: true });
});

/** The chat runs as this agent, or as no agent, in a folder no agent owns. */
function chatRunsAs(agentPath: string | null): void {
  vi.spyOn(runtimeRegistry, 'getNativeSessionCwd').mockReturnValue(agentPath ?? shared);
  vi.spyOn(runtimeRegistry, 'getSessionAgentPath').mockResolvedValue(agentPath);
}

const agent = (inactive?: 'revoked'): AgentIdentity => ({
  agentPath: home,
  displayName: 'Juno',
  createdAt: '2026-12-01T00:00:00.000Z',
  ...(inactive ? { inactive } : {}),
});

const path = () => `/api/sessions/${CHAT}/queue/${second}`;
const CHANGES = {
  reword: () => request(site.server).patch(path()).send({ content: 'Something else.' }),
  move: () =>
    request(site.server)
      .patch(path())
      .send({ move: { before: first } }),
  remove: () => request(site.server).delete(path()),
};
const changes = Object.keys(CHANGES) as (keyof typeof CHANGES)[];
const words = () => store.list(CHAT).map((message) => message.content);
const UNCHANGED = ['Draft the release notes.', 'Then check the links.'];
const CHANGED = {
  reword: ['Draft the release notes.', 'Something else.'],
  move: ['Then check the links.', 'Draft the release notes.'],
  remove: ['Draft the release notes.'],
};

describe.each(changes)('a waiting message, to %s it', (change) => {
  it.each(['no-level', 'full'])('refuses a key, whatever its level (%s)', async (keyId) => {
    chatRunsAs(home);
    as.user = keyUser(keyId) as RequestUser;
    const res = await CHANGES[change]();
    expect([res.status, res.body.code]).toEqual([403, 'forbidden']);
    expect(words()).toEqual(UNCHANGED);
  });

  it('refuses a caller DorkOS cannot name', async () => {
    chatRunsAs(null);
    as.identity = agent('revoked');
    const res = await CHANGES[change]();
    expect([res.status, res.body.code]).toEqual([403, 'forbidden']);
    expect(words()).toEqual(UNCHANGED);
  });

  it('lets the person', async () => {
    chatRunsAs(home);
    expect((await CHANGES[change]()).status).toBe(200);
    expect(words()).toEqual(CHANGED[change]);
  });

  it('lets an agent with no limits, in its own chat', async () => {
    chatRunsAs(home);
    as.identity = agent();
    expect((await CHANGES[change]()).status).toBe(200);
    expect(words()).toEqual(CHANGED[change]);
  });
});
