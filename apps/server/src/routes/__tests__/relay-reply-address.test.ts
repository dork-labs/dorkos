/**
 * @vitest-environment node
 *
 * Who may have an agent's answer sent to a chat outside DorkOS, by naming it as
 * `replyTo` on `POST /api/relay/messages`: the person and a live agent. The bus,
 * the binding store, the consent gate and the agent adapter are real; only the
 * chat app and the model are stand-ins.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from '@dorkos/test-utils/supertest';
import { createTestDb } from '@dorkos/test-utils/db';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import {
  AdapterRegistry,
  ClaudeCodeAdapter,
  RelayCore,
  noopLogger,
  type RelayAdapter,
} from '@dorkos/relay';
import { PROGRAM_LEVELS } from '@dorkos/shared/program-schemas';
import { installProgramReach } from '../../lib/program-reach/program-reach.js';
import { installPrograms, keyUser } from '../../lib/program-reach/__tests__/program-fixture.js';
import type { AgentIdentity } from '../../services/core/agent-identity/index.js';
import type { RequestUser } from '../../services/core/auth/session-gate.js';
import { initConfigManager } from '../../services/core/config-manager.js';
import { runtimeRegistry } from '../../services/core/runtime-registry.js';
import { BindingStore } from '../../services/relay/binding-store.js';
import { createInitiateConsentGate } from '../../services/relay/initiate-consent.js';
import { relayRoutesListener } from './relay-routes-listener.js';

const SCOUT = 'relay.agent.default.scout';
const OUTSIDE_CHAT = 'relay.human.telegram.tg1.4242';
const site = swappableServer();
const as: { user?: RequestUser; identity?: AgentIdentity } = {};
let dir: string;
let relayCore: RelayCore;
/** What the outside chat was sent. */
let posted: unknown[];
/** The model's turns. */
let sendMessage: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'dorkos-reply-address-'));
  initConfigManager(dir);
  installPrograms([
    { id: 'no-level', row: { reach: 'all' } },
    {
      id: 'full',
      row: { reach: 'all', levelJson: JSON.stringify(PROGRAM_LEVELS['Full autonomy']) },
    },
  ]);
  const db = createTestDb();
  runtimeRegistry.setDb(db);
  const registry = new AdapterRegistry();
  registry.setLogger(noopLogger);
  relayCore = new RelayCore({
    db,
    dataDir: join(dir, 'relay'),
    adapterRegistry: registry,
    logger: noopLogger,
  });
  const bindingStore = new BindingStore(join(dir, 'relay'));
  await bindingStore.create({ adapterId: 'tg1', agentId: 'scout', canInitiate: false });
  relayCore.setInitiateConsentGate(
    createInitiateConsentGate({ bindingStore, resolveAgentSubject: () => SCOUT })
  );
  posted = [];
  await registry.register({
    id: 'tg1',
    subjectPrefix: 'relay.human.telegram.tg1',
    displayName: 'Telegram',
    start: async () => {},
    stop: async () => {},
    deliver: async (_subject, envelope) => {
      posted.push(envelope.payload);
      return { success: true };
    },
    getStatus: () => ({
      state: 'connected',
      messageCount: { inbound: 0, outbound: 0 },
      errorCount: 0,
    }),
  } as RelayAdapter);
  sendMessage = vi.fn(async function* () {
    yield { type: 'text_delta', data: { text: 'The answer.' } };
    yield { type: 'done', data: {} };
  });
  await registry.register(
    new ClaudeCodeAdapter(
      'claude-code',
      { defaultCwd: dir },
      {
        agentManager: {
          ensureSession: vi.fn(),
          sendMessage,
          getInternalSessionId: vi.fn(),
          approveTool: vi.fn(),
          interruptQuery: vi.fn(),
        } as never,
        traceStore: { insertSpan: vi.fn(), updateSpan: vi.fn() },
        logger: noopLogger,
        approvalAuthorizer: () => true,
      }
    )
  );
  delete as.user;
  delete as.identity;
  site.mount(
    relayRoutesListener(
      {
        relayCore,
        agentSubjectOf: () => 'relay.agent.default.porter',
        chatMesh: () =>
          ({
            listWithPaths: () => [{ id: 'scout', name: 'scout', projectPath: dir }],
            getProjectPath: () => dir,
          }) as never,
      },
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

afterEach(async () => {
  await relayCore.close();
  installProgramReach(null);
  rmSync(dir, { recursive: true, force: true });
});

const agent = (inactive?: 'revoked'): AgentIdentity => ({
  agentPath: '/made-up/agents/porter',
  displayName: 'Porter',
  createdAt: '2026-12-01T00:00:00.000Z',
  ...(inactive ? { inactive } : {}),
});

const CALLERS = {
  'a key with no level': () => (as.user = keyUser('no-level') as RequestUser),
  'a key at Full': () => (as.user = keyUser('full') as RequestUser),
  'a caller DorkOS cannot name': () => (as.identity = agent('revoked')),
  'the person': () => {},
  'a live agent': () => (as.identity = agent()),
};

/** Send a message to `subject` (the agent), asking for its answer at `replyTo`. */
function send(caller: keyof typeof CALLERS, replyTo?: string, subject = SCOUT) {
  CALLERS[caller]();
  return request(site.server)
    .post('/api/relay/messages')
    .send({
      subject,
      from: 'relay.external.script',
      payload: { content: 'hello' },
      ...(replyTo === undefined ? {} : { replyTo }),
    });
}

describe('an answer sent to a chat outside DorkOS', () => {
  it.each(['a key with no level', 'a key at Full', 'a caller DorkOS cannot name'] as const)(
    'is refused to %s, and no turn starts',
    async (caller) => {
      const res = await send(caller, OUTSIDE_CHAT);
      expect([res.status, res.body.code]).toEqual([403, 'person_only']);
      expect(sendMessage).not.toHaveBeenCalled();
      expect(posted).toEqual([]);
    }
  );

  it.each(['the person', 'a live agent'] as const)('goes there for %s', async (caller) => {
    expect((await send(caller, OUTSIDE_CHAT)).status).toBe(200);
    await vi.waitFor(() => expect(JSON.stringify(posted)).toContain('The answer.'));
  });

  it.each([undefined, 'relay.inbox.script'])(
    'does not hold up a key that asks for its answer at %s',
    async (replyTo) => {
      expect((await send('a key with no level', replyTo)).status).toBe(200);
      await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledOnce());
      expect(posted).toEqual([]);
    }
  );
});

describe('a message that does more than start an agent’s turn', () => {
  it.each([
    ['to a mailbox', undefined, 'relay.inbox.script'],
    ['to an address DorkOS does not know', undefined, 'relay.made-up.address'],
    ['answered at an address DorkOS does not know', 'relay.made-up.address', SCOUT],
  ])('needs Full autonomy from a key: %s', async (_what, replyTo, subject) => {
    const publish = vi.spyOn(relayCore, 'publish');
    const refused = await send('a key with no level', replyTo, subject);
    expect([refused.status, refused.body.code]).toEqual([403, 'forbidden']);
    expect(refused.body.detail).toContain('Full autonomy');
    expect(publish).not.toHaveBeenCalled();
    await send('a key at Full', replyTo, subject);
    expect(publish).toHaveBeenCalled();
  });
});
