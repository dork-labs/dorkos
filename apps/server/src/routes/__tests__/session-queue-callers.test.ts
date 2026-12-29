/**
 * Who may reword, move or remove a message waiting in a chat: the person, and
 * an agent with no limits in its own chat. Every other caller sends a message
 * of its own, which carries that caller's level and marks.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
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
  countWhileRunning,
  resetLiveOutsiderTurns,
} from '../../services/core/turn-power/live-outsider-turns.js';
import {
  MessageQueueStore,
  setMessageQueueStore,
} from '../../services/session/message-queue-store.js';
import { registerClaudeCodeFacts } from '../../startup/register-claude-code-facts.js';
import { setQueuedMessageControl } from '../../services/core/runtime-doors/chat-turns/queued-message-capabilities.js';
import { markIngress } from '../../services/core/remote/ingress-mark.js';
import { queuedMessageControl } from '../session-queue-handler.js';
import { chatReadRoutes } from './chat-read-routes.js';

// Unregistered, the protected-folder rule refuses every folder.
registerClaudeCodeFacts();

const CHAT = '00000000-0000-4000-8000-0000000000ce';
const site = swappableServer();
const as: { user?: RequestUser; identity?: AgentIdentity; network?: boolean } = {};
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
  delete as.network;
  setQueuedMessageControl(queuedMessageControl(undefined, () => true));
  site.mount(
    honoGroupListener(
      { path: '/', routes: chatReadRoutes() },
      {
        before: async (c, next) => {
          if (as.user) c.set('user', as.user);
          if (as.identity) c.set('agentIdentity', as.identity);
          if (as.network) markIngress(c.env.incoming, 'lan');
          await next();
        },
      }
    )
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  setMessageQueueStore(undefined);
  setQueuedMessageControl(undefined);
  installProgramReach(null);
  resetLiveOutsiderTurns();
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

/** A turn of the agent's that read words from outside the team is running. */
function agentTurnIsMarked(): void {
  void countWhileRunning(
    { forAgent: home },
    { outsider: true },
    (async function* () {
      await new Promise(() => undefined);
    })()
  ).next();
}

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
    expect([res.status, res.body.code]).toEqual([403, 'person_only']);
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

  it('refuses the chat’s own agent while a turn of its reads outside words', async () => {
    chatRunsAs(home);
    as.identity = agent();
    agentTurnIsMarked();
    const res = await CHANGES[change]();
    expect([res.status, res.body.code]).toEqual([403, 'forbidden']);
    expect(words()).toEqual(UNCHANGED);
  });
});

describe('a waiting message, by id', () => {
  const invoke = (id: string, input: object) =>
    request(site.server).post(`/api/capabilities/${id}/invoke`).send(input);
  const removeById = () =>
    invoke('sessions.remove_queued_message', { id: CHAT, messageId: second });

  it('refuses a key, whatever its level', async () => {
    chatRunsAs(home);
    as.user = keyUser('full') as RequestUser;
    for (const verb of ['update', 'remove', 'send']) {
      const res = await invoke(`sessions.${verb}_queued_message`, {
        id: CHAT,
        messageId: second,
        ...(verb === 'update' && { change: { content: 'Something else.' } }),
      });
      expect([res.status, res.body.code], verb).toEqual([403, 'person_only']);
    }
    expect(words()).toEqual(UNCHANGED);
  });

  it('lets the person remove one', async () => {
    chatRunsAs(home);
    expect((await removeById()).status).toBe(200);
    expect(words()).toEqual(CHANGED.remove);
  });

  it('refuses an agent a change while a turn of its reads outside words', async () => {
    chatRunsAs(home);
    as.identity = agent();
    agentTurnIsMarked();
    const change = { content: 'Something else.' };
    for (const res of [
      await removeById(),
      await invoke('sessions.update_queued_message', { id: CHAT, messageId: second, change }),
    ]) {
      expect([res.status, res.body.code]).toEqual([403, 'forbidden']);
    }
    expect(words()).toEqual(UNCHANGED);
  });

  it('refuses an agent whose turns the network holds a removal on /invoke', async () => {
    chatRunsAs(home);
    as.identity = agent();
    as.network = true;
    const res = await removeById();
    expect([res.status, res.body.code]).toEqual([403, 'forbidden']);
    expect(words()).toEqual(UNCHANGED);
  });
});

it('refuses an agent whose turns the network holds a removal on the REST path', async () => {
  chatRunsAs(home);
  as.identity = agent();
  as.network = true;
  const res = await CHANGES.remove();
  expect([res.status, res.body.code]).toEqual([403, 'forbidden']);
  expect(words()).toEqual(UNCHANGED);
});

it('sends one now for a person in the app only, never for the chat’s own agent', async () => {
  chatRunsAs(home);
  as.identity = agent();
  const res = await request(site.server).post(`${path()}/steer`);
  expect([res.status, res.body.code]).toEqual([403, 'person_only']);
  expect(words()).toEqual(UNCHANGED);
});
