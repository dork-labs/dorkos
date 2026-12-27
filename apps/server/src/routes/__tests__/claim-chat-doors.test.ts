/**
 * Claiming a waiting chat (`relay.claim_chat`, DOR-4978) on its own path and by its id: which
 * chat a claim names, the answer while the claim feed is off, and what an unexpected error says.
 * The path's other answers are in `unclaimed-chats.test.ts`.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { Server } from 'node:http';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { createDb, runMigrations, type Db } from '@dorkos/db';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspect } from 'node:util';
import { BindingStore } from '../../services/relay/binding-store.js';
import { UnclaimedChatStore } from '../../services/relay/unclaimed-chat-store.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { capabilityGroup } from '../../http/__tests__/capability-group.js';
import {
  claimFeedDepsFrom,
  claimFeedDomain,
  type ClaimFeedRouteDeps,
} from '../../services/relay/claim-feed/claim-feed-capabilities.js';
import { claimChatDomain } from '../../services/relay/claim-feed/claim-chat.js';
import {
  composeRegistry,
  initCapabilityTierGate,
  resetCapabilityTierGate,
} from '../../services/core/capabilities/index.js';
import { ApprovalService } from '../../services/core/approvals/index.js';
import { PROGRAM_LEVELS, type ProgramLevelName } from '@dorkos/shared/program-schemas';
import { useProgramKeys } from '../../http/__tests__/program-keys.js';
import { everyKeyReachesAll } from '../../lib/program-reach/__tests__/program-fixture.js';
import { installProgramReach } from '../../lib/program-reach/program-reach.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { logger } from '../../lib/logger.js';
import { noopLogger } from '@dorkos/shared/logger';

// The `/api` chain reads config (login, the host allowlist); nothing is set.
vi.mock('../../services/core/config-manager.js', () => ({
  configManager: { get: vi.fn().mockReturnValue(null), set: vi.fn() },
}));

/**
 * The claim feed behind the real `/api` chain, on the capability mount and `/invoke`
 * (DOR-4978), with the deps startup builds from the same route deps.
 */
function claimFeed(deps: ClaimFeedRouteDeps | undefined) {
  const doorDeps = claimFeedDepsFrom(true, deps);
  return honoGroupListener([
    ...(deps ? [capabilityGroup(claimFeedDomain, doorDeps)] : []),
    capabilityGroup(claimChatDomain, doorDeps),
    {
      path: '/api/capabilities',
      routes: createCapabilitiesInvokeRoutes(
        composeRegistry([claimChatDomain], { logger: noopLogger, ...doorDeps })
      ),
    },
  ]);
}

useProgramKeys([{ bearer: 'made-up-key', keyId: 'key-1', userId: 'owner-1' }]);

/** The claim's other door: its input names the chat beside the body. */
const INVOKE_CLAIM = '/api/capabilities/relay.claim_chat/invoke';

describe('claiming a waiting chat, by its path and by id', () => {
  const target = swappableServer();
  let db: Db;
  let tmpDir: string;
  let bindingStore: BindingStore;
  let store: UnclaimedChatStore;
  let app: Server;

  beforeEach(async () => {
    db = createDb(':memory:');
    runMigrations(db);
    tmpDir = mkdtempSync(join(tmpdir(), 'dorkos-claim-doors-'));
    bindingStore = new BindingStore(tmpDir);
    await bindingStore.init();
    store = new UnclaimedChatStore(db);
    app = target.mount(
      claimFeed({ store, bindingStore, meshCore: { getProjectPath: () => '/proj/a' } })
    );
  });

  afterEach(async () => {
    await bindingStore.shutdown();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it('claims the chat its path names, whatever id the body holds', async () => {
    const [named, other] = ['123', '456'].map(
      (chatId) => store.recordSighting({ adapterId: 'tg-bot', chatId, chatKind: 'dm' }).chat
    );
    const res = await request(app)
      .post(`/api/relay/unclaimed-chats/${named!.id}/binding`)
      .send({ id: other!.id, agentId: 'agent-a' });
    expect(res.status).toBe(201);
    expect(res.body.binding.chatId).toBe('123');
    expect(store.getById(other!.id)?.status).toBe('pending');
  });

  it('claims through /invoke as on its own path', async () => {
    const chat = store.recordSighting({ adapterId: 'tg-bot', chatId: '123', chatKind: 'dm' }).chat;
    const res = await request(app)
      .post(INVOKE_CLAIM)
      .send({ id: chat.id, claim: { agentId: 'agent-a' } });
    expect(res.status).toBe(200);
    expect(store.getById(chat.id)?.status).toBe('claimed');
    expect(bindingStore.getAll()).toHaveLength(1);
  });

  describe.each([
    ['its path', (id: string) => `/api/relay/unclaimed-chats/${id}/binding`, 201],
    ['its id', () => INVOKE_CLAIM, 200],
  ] as const)('with a key, by %s', (door, url, claimed) => {
    let approvals: ApprovalService;
    beforeEach(() => {
      approvals = new ApprovalService(db);
      initCapabilityTierGate({ approvals });
    });
    afterEach(() => {
      installProgramReach(null);
      resetCapabilityTierGate();
    });

    /** Claim a new chat with a key at this level. */
    async function claimAt(level: ProgramLevelName, looser: object = {}) {
      everyKeyReachesAll(PROGRAM_LEVELS[level]);
      const { id } = store.recordSighting({ adapterId: 'tg', chatId: '9', chatKind: 'dm' }).chat;
      const claim = { agentId: 'agent-a', ...looser };
      const send = (headers: Record<string, string> = {}) =>
        request(app)
          .post(url(id))
          .set({ Authorization: 'Bearer made-up-key', ...headers })
          .send(door === 'its id' ? { id, claim } : claim);
      return { id, send, res: await send() };
    }

    it.each(['Ask first', 'Act', 'Full autonomy'] as const)(
      'refuses a looser claim at %s, with no card and no route',
      async (level) => {
        const { res } = await claimAt(level, { permissionMode: 'bypassPermissions' });
        expect(res.status).toBe(403);
        expect(res.body).toMatchObject({
          code: 'operator_only',
          detail: 'Only the owner can change what a chat connection may do, in the app.',
        });
        expect(approvals.listPending()).toEqual([]);
        expect(bindingStore.getAll()).toEqual([]);
      }
    );

    it('answers a claim at the default mode by its level', async () => {
      expect((await claimAt('Read only')).res.status).toBe(403);
      expect(approvals.listPending()).toEqual([]);

      const { id, send, res } = await claimAt('Ask first', { bridge: false });
      expect([res.status, res.body.status]).toEqual([202, 'approval_required']);
      expect(bindingStore.getAll()).toEqual([]);
      const [card] = approvals.listPending();
      for (const shown of [id, 'agent-a']) expect(card?.summary).toContain(shown);
      expect(approvals.grant(res.body.approvalId)).toBeUndefined();
      const yes = { 'X-DorkOS-Approval': res.body.approvalToken };
      expect((await send(yes)).status).toBe(claimed);
      expect(bindingStore.getAll()).toHaveLength(1);
    });

    it('runs one at the default mode at Full autonomy', async () => {
      expect((await claimAt('Full autonomy')).res.status).toBe(claimed);
      expect(bindingStore.getAll()).toHaveLength(1);
    });
  });

  it('answers the bare /api 404 where the claim feed is not running', async () => {
    const off = target.mount(claimFeed(undefined));
    const own = '/api/relay/unclaimed-chats/c1/binding';
    for (const [path, body] of [
      [own, { agentId: 'agent-a' }],
      // The hold is asked first: it must not hold a claim nothing can run.
      [own, { agentId: 'agent-a', permissionMode: 'bypassPermissions' }],
      [INVOKE_CLAIM, { id: 'c1', claim: { agentId: 'agent-a' } }],
    ] as const) {
      const res = await request(off).post(path).send(body);
      expect(res.status).toBe(404);
      expect(res.body.detail).toBe('This server has no API route at that path.');
    }
  });

  it.each([
    ['the route store fails', 'create', 'Couldn’t claim that chat. Try again.'],
    ['the claim feed fails', 'claim', 'DorkOS hit an error. It’s in the server log.'],
  ] as const)('keeps an error’s own words private when %s', async (_l, at, detail) => {
    const marker = 'made-up-private-marker';
    const levels = ['debug', 'info', 'warn', 'error'] as const;
    const spies = levels.map((level) => vi.spyOn(logger, level));
    const fail = () => {
      throw new TypeError(marker);
    };
    if (at === 'create') vi.spyOn(bindingStore, 'create').mockImplementation(fail);
    else vi.spyOn(store, 'claim').mockImplementation(fail);
    const chat = store.recordSighting({
      adapterId: 'tg-bot',
      chatId: '123',
      chatKind: 'dm',
    }).chat;
    const res = await request(app)
      .post(`/api/relay/unclaimed-chats/${chat.id}/binding`)
      .send({ agentId: 'agent-a' });
    expect(res.status).toBe(500);
    expect(res.body).toMatchObject({ code: 'internal_error', detail });
    expect(res.text).not.toContain(marker);
    const logged = spies.flatMap((spy) => spy.mock.calls);
    expect(inspect(logged, { depth: 8 })).not.toContain(marker);
    expect(inspect(logged, { depth: 8 })).toContain('TypeError');
    vi.restoreAllMocks();
  });
});
