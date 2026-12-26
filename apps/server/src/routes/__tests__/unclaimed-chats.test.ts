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
import type { BridgeLifecycle } from '../../services/relay/chat-bridge/index.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { capabilityGroup } from '../../http/__tests__/capability-group.js';
import {
  claimFeedDepsFrom,
  claimFeedDomain,
  type ClaimFeedRouteDeps,
} from '../../services/relay/claim-feed/claim-feed-capabilities.js';
import { claimChatDomain } from '../../services/relay/claim-feed/claim-chat.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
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

/** The claim's other door: its input names the chat beside the body. */
const INVOKE_CLAIM = '/api/capabilities/relay.claim_chat/invoke';

/**
 * A lifecycle stand-in that mutates the real `BindingStore` exactly as the
 * real coordinator does — `bridge()` flips `bridge: 'room'` + a roomId — so a
 * route re-read reflects a real flip, not a mock artifact. Mirrors
 * `relay-bindings-bridge.test.ts`'s `createLifecycle`.
 */
function fakeLifecycle(
  bindingStore: BindingStore,
  opts: { throwOnBridge?: Error; roomId?: string } = {}
) {
  const bridge = vi.fn(async (input: { bindingId: string }) => {
    if (opts.throwOnBridge) throw opts.throwOnBridge;
    const roomId = opts.roomId ?? 'room-9';
    await bindingStore.update(input.bindingId, { bridge: 'room', roomId });
    return { id: roomId, adopted: false };
  });
  return { bridge, unbridge: vi.fn(), rebridge: vi.fn() } as unknown as BridgeLifecycle;
}

describe('unclaimed-chats router', () => {
  const target = swappableServer();
  let db: Db;
  let tmpDir: string;
  let bindingStore: BindingStore;
  let store: UnclaimedChatStore;
  let app: Server;

  beforeEach(async () => {
    db = createDb(':memory:');
    runMigrations(db);
    tmpDir = mkdtempSync(join(tmpdir(), 'dorkos-unclaimed-'));
    bindingStore = new BindingStore(tmpDir);
    await bindingStore.init();
    store = new UnclaimedChatStore(db);

    app = target.mount(
      claimFeed({
        store,
        bindingStore,
        meshCore: { getProjectPath: (id: string) => (id === 'agent-a' ? '/proj/a' : undefined) },
      })
    );
  });

  afterEach(async () => {
    await bindingStore.shutdown();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it('GET lists pending chats by default', async () => {
    store.recordSighting({ adapterId: 'tg-bot', chatId: '123', chatKind: 'dm' });
    const res = await request(app).get('/api/relay/unclaimed-chats');
    expect(res.status).toBe(200);
    expect(res.body.chats).toHaveLength(1);
  });

  it('GET filters by status', async () => {
    const chat = store.recordSighting({ adapterId: 'tg-bot', chatId: '123', chatKind: 'dm' }).chat;
    store.block(chat.id);
    const pending = await request(app).get('/api/relay/unclaimed-chats?status=pending');
    expect(pending.body.chats).toHaveLength(0);
    const blocked = await request(app).get('/api/relay/unclaimed-chats?status=blocked');
    expect(blocked.body.chats).toHaveLength(1);
    // A status the feed doesn't know reads the pending chats, as the hand route did.
    const unknown = await request(app).get('/api/relay/unclaimed-chats?status=everything');
    expect(unknown.status).toBe(200);
    expect(unknown.body.chats).toHaveLength(0);
  });

  it('AC3.4: claim creates a binding through the uniqueness-checked path and marks the chat claimed', async () => {
    const chat = store.recordSighting({ adapterId: 'tg-bot', chatId: '123', chatKind: 'dm' }).chat;
    const res = await request(app)
      .post(`/api/relay/unclaimed-chats/${chat.id}/binding`)
      .send({ agentId: 'agent-a' });

    expect(res.status).toBe(201);
    expect(res.body.binding).toMatchObject({
      adapterId: 'tg-bot',
      chatId: '123',
      agentId: 'agent-a',
    });
    expect(store.getById(chat.id)?.status).toBe('claimed');
    expect(store.getById(chat.id)?.decidedAgentId).toBe('agent-a');
  });

  // DOR-907: the full chain — a group sighting persists its raw platform type to
  // SQLite, and claiming it copies that type onto the created binding, so the
  // "Bridge to a channel" action can later bridge it as a channel. Real stores
  // and a real DB, no mocks: the binding is read back from the JSON store.
  it('DOR-907: claim copies the sighting platformChatType onto the created binding', async () => {
    const chat = store.recordSighting({
      adapterId: 'tg-bot',
      chatId: '999',
      channelType: 'group',
      chatKind: 'group',
      platformChatType: 'supergroup',
    }).chat;

    const res = await request(app)
      .post(`/api/relay/unclaimed-chats/${chat.id}/binding`)
      .send({ agentId: 'agent-a' });

    expect(res.status).toBe(201);
    expect(res.body.binding.platformChatType).toBe('supergroup');
    // And it is actually on the persisted binding, not just the response.
    expect(bindingStore.getById(res.body.binding.id)?.platformChatType).toBe('supergroup');
  });

  // DOR-907: a broadcast sighting round-trips its `channel` type onto the
  // binding too — the binding the bridge action will refuse precisely.
  it('DOR-907: claim on a broadcast sighting carries channel onto the binding', async () => {
    const chat = store.recordSighting({
      adapterId: 'tg-bot',
      chatId: '777',
      channelType: 'group',
      chatKind: 'group',
      platformChatType: 'channel',
    }).chat;

    const res = await request(app)
      .post(`/api/relay/unclaimed-chats/${chat.id}/binding`)
      .send({ agentId: 'agent-a' });

    expect(res.status).toBe(201);
    expect(res.body.binding.platformChatType).toBe('channel');
    expect(bindingStore.getById(res.body.binding.id)?.platformChatType).toBe('channel');
  });

  it('AC3.4: claiming a chat a manual binding has since taken 409s (the same race the create route handles)', async () => {
    const chat = store.recordSighting({ adapterId: 'tg-bot', chatId: '123', chatKind: 'dm' }).chat;
    // Someone else bound this chat manually in the meantime.
    await bindingStore.create({ adapterId: 'tg-bot', agentId: 'agent-a', chatId: '123' });

    const res = await request(app)
      .post(`/api/relay/unclaimed-chats/${chat.id}/binding`)
      .send({ agentId: 'agent-a' });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('chat_already_bound');
    // The unclaimed chat was NOT marked claimed on the failed attempt.
    expect(store.getById(chat.id)?.status).toBe('pending');
  });

  // The sentence and `conflict` are what the claim card shows (DOR-4978).
  it('names the route that holds the chat, the same on /invoke, and logs none of it', async () => {
    const debug = vi.spyOn(logger, 'debug');
    const chat = store.recordSighting({ adapterId: 'tg-bot', chatId: '123', chatKind: 'dm' }).chat;
    const held = await bindingStore.create({
      adapterId: 'tg-bot',
      agentId: 'agent-a',
      chatId: '123',
      label: 'Northwind support',
    });
    const rest = await request(app)
      .post(`/api/relay/unclaimed-chats/${chat.id}/binding`)
      .send({ agentId: 'agent-a' });
    const invoked = await request(app).post(INVOKE_CLAIM).send({ id: chat.id, agentId: 'agent-a' });
    for (const res of [rest, invoked]) {
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({
        code: 'chat_already_bound',
        detail: `Chat '123' on adapter 'tg-bot' is already bound to agent 'agent-a' (binding ${held.id}).`,
      });
      expect(res.body.conflict).toEqual({
        bindingId: held.id,
        agentId: 'agent-a',
        label: 'Northwind support',
      });
    }
    expect(JSON.stringify(debug.mock.calls)).not.toContain('Northwind support');
    debug.mockRestore();
  });

  it('answers a bad body with its issues', async () => {
    const chat = store.recordSighting({ adapterId: 'tg-bot', chatId: '123', chatKind: 'dm' }).chat;
    const path = `/api/relay/unclaimed-chats/${chat.id}/binding`;
    const bad = { agentId: '', permissionMode: 'no-such-mode' };
    const named = { id: chat.id, ...bad };
    for (const res of [
      await request(app).post(path).send(bad),
      await request(app).post(INVOKE_CLAIM).send(named),
    ]) {
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('invalid_request');
      expect(Object.keys(res.body.issues.fieldErrors)).toEqual(['agentId', 'permissionMode']);
    }
    expect((await request(app).post(path)).status).toBe(400);
    expect(bindingStore.getAll()).toHaveLength(0);
  });

  it('claims through /invoke as on its own path', async () => {
    const chat = store.recordSighting({ adapterId: 'tg-bot', chatId: '123', chatKind: 'dm' }).chat;
    const res = await request(app).post(INVOKE_CLAIM).send({ id: chat.id, agentId: 'agent-a' });
    expect(res.status).toBe(200);
    expect(store.getById(chat.id)?.status).toBe('claimed');
    expect(bindingStore.getAll()).toHaveLength(1);
  });

  it('answers the bare /api 404 where the claim feed is not running', async () => {
    const off = target.mount(claimFeed(undefined));
    const own = '/api/relay/unclaimed-chats/c1/binding';
    for (const [path, body] of [
      [own, { agentId: 'agent-a' }],
      // The hold is asked first: it must not hold a claim nothing can run.
      [own, { agentId: 'agent-a', permissionMode: 'bypassPermissions' }],
      [INVOKE_CLAIM, { id: 'c1', agentId: 'agent-a' }],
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

  it('claim 400s for an agent the mesh does not know about', async () => {
    const chat = store.recordSighting({ adapterId: 'tg-bot', chatId: '123', chatKind: 'dm' }).chat;
    const res = await request(app)
      .post(`/api/relay/unclaimed-chats/${chat.id}/binding`)
      .send({ agentId: 'ghost-agent' });
    expect(res.status).toBe(400);
    expect(res.body.detail).toBe('That agent isn’t registered. Pick another.');
  });

  it('claim 404s for an unknown chat id, whatever the body holds', async () => {
    const path = '/api/relay/unclaimed-chats/does-not-exist/binding';
    for (const body of [{ agentId: 'agent-a' }, { agentId: 7 }, [], [{ agentId: 'agent-a' }]]) {
      const res = await request(app).post(path).send(body);
      expect(res.status).toBe(404);
      expect(res.body.detail).toBe('That chat isn’t waiting to be claimed.');
    }
  });

  it('POST /:id/ignore mutes a chat, idempotently', async () => {
    const chat = store.recordSighting({ adapterId: 'tg-bot', chatId: '123', chatKind: 'dm' }).chat;
    const first = await request(app).post(`/api/relay/unclaimed-chats/${chat.id}/ignore`);
    expect(first.status).toBe(204);
    const second = await request(app).post(`/api/relay/unclaimed-chats/${chat.id}/ignore`);
    expect(second.status).toBe(204);
    expect(store.getById(chat.id)?.status).toBe('ignored');
  });

  it('POST /:id/block blocks a chat, idempotently', async () => {
    const chat = store.recordSighting({ adapterId: 'tg-bot', chatId: '123', chatKind: 'dm' }).chat;
    const res = await request(app).post(`/api/relay/unclaimed-chats/${chat.id}/block`);
    expect(res.status).toBe(204);
    expect(store.isBlocked('tg-bot', '123')).toBe(true);
  });
});

/**
 * "Answer in a channel" (chats-as-channels spec §3.1, task 2.1, DOR-882) — the
 * claim card's primary action. Claims, binds, and bridges through the SAME
 * `BridgeLifecycle.bridge()` path task 1.14 (DOR-878) already uses; there is
 * no second create path. A bridge failure must never leave a broken partial
 * state — the claim (this task's "Answer privately", unchanged) already
 * stands on its own, so failure degrades to that and reports why.
 */
describe('unclaimed-chats router — "Answer in a channel" (DOR-882)', () => {
  const target = swappableServer();
  let db: Db;
  let tmpDir: string;
  let bindingStore: BindingStore;
  let store: UnclaimedChatStore;

  beforeEach(async () => {
    db = createDb(':memory:');
    runMigrations(db);
    tmpDir = mkdtempSync(join(tmpdir(), 'dorkos-unclaimed-bridge-'));
    bindingStore = new BindingStore(tmpDir);
    await bindingStore.init();
    store = new UnclaimedChatStore(db);
  });

  afterEach(async () => {
    await bindingStore.shutdown();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  function createApp(lifecycle?: BridgeLifecycle, withMesh = true) {
    return target.mount(
      claimFeed({
        store,
        bindingStore,
        ...(withMesh && {
          meshCore: { getProjectPath: (id: string) => (id === 'agent-a' ? '/proj/a' : undefined) },
        }),
        ...(lifecycle && { lifecycle }),
      })
    );
  }

  it('claims, binds, and bridges atomically in one call — the response binding carries the room', async () => {
    const lifecycle = fakeLifecycle(bindingStore, { roomId: 'room-42' });
    const app = createApp(lifecycle);
    const chat = store.recordSighting({
      adapterId: 'tg-bot',
      chatId: '123',
      chatKind: 'dm',
      platformChatType: 'private',
    }).chat;

    const res = await request(app)
      .post(`/api/relay/unclaimed-chats/${chat.id}/binding`)
      .send({ agentId: 'agent-a', bridge: true });

    expect(res.status).toBe(201);
    expect(res.body.bridgeError).toBeUndefined();
    expect(res.body.binding).toMatchObject({ bridge: 'room', roomId: 'room-42' });
    expect(lifecycle.bridge).toHaveBeenCalledTimes(1);
    expect(lifecycle.bridge).toHaveBeenCalledWith({
      adapterId: 'tg-bot',
      chatId: '123',
      bindingId: res.body.binding.id,
      agentId: 'agent-a',
      chatType: 'private',
      channelType: null,
      title: '123',
      agentPath: '/proj/a',
    });
    // All four artifacts: the unclaimed row is claimed, the binding exists
    // and is bridged, and the room the lifecycle minted is what the binding
    // now points at (the fourth — the room itself — is BridgeLifecycle's own
    // property, asserted at lifecycle.test.ts and room-bridged-create.test.ts;
    // this suite pins that the claim route reaches it atomically).
    expect(store.getById(chat.id)?.status).toBe('claimed');
    expect(bindingStore.getById(res.body.binding.id)).toMatchObject({
      bridge: 'room',
      roomId: 'room-42',
    });
  });

  it("'Answer privately' (bridge omitted) never touches the lifecycle", async () => {
    const lifecycle = fakeLifecycle(bindingStore);
    const app = createApp(lifecycle);
    const chat = store.recordSighting({ adapterId: 'tg-bot', chatId: '123', chatKind: 'dm' }).chat;

    const res = await request(app)
      .post(`/api/relay/unclaimed-chats/${chat.id}/binding`)
      .send({ agentId: 'agent-a' });

    expect(res.status).toBe(201);
    expect(lifecycle.bridge).not.toHaveBeenCalled();
    expect(res.body.binding.bridge).toBe('off');
  });

  it('a bridge failure leaves the claim standing, never a binding that says bridged over a broken room', async () => {
    const lifecycle = fakeLifecycle(bindingStore, { throwOnBridge: new Error('room mint failed') });
    const warn = vi.spyOn(logger, 'warn');
    const app = createApp(lifecycle);
    const chat = store.recordSighting({
      adapterId: 'tg-bot',
      chatId: '123',
      chatKind: 'dm',
      platformChatType: 'private',
    }).chat;

    const res = await request(app)
      .post(`/api/relay/unclaimed-chats/${chat.id}/binding`)
      .send({ agentId: 'agent-a', bridge: true });

    // The claim itself succeeded — the person is not left with an unclaimed
    // chat because a room failed to mint.
    expect(res.status).toBe(201);
    // An exception's own text reaches neither the answer nor the log.
    expect(inspect(warn.mock.calls)).toContain('bridging failed');
    expect(inspect(warn.mock.calls)).not.toContain('room mint failed');
    warn.mockRestore();
    expect(res.body.bridgeError).toBe('The chat’s room couldn’t be made. Try again.');
    expect(res.body.binding.bridge).toBe('off');
    expect(res.body.binding.roomId).toBeNull();
    expect(store.getById(chat.id)?.status).toBe('claimed');
    // Persisted, not just the response: no partial bridge survives.
    expect(bindingStore.getById(res.body.binding.id)).toMatchObject({
      bridge: 'off',
      roomId: null,
    });
  });

  it('with no lifecycle wired, bridge: true still claims privately and says why', async () => {
    const app = createApp(undefined);
    const chat = store.recordSighting({ adapterId: 'tg-bot', chatId: '123', chatKind: 'dm' }).chat;

    const res = await request(app)
      .post(`/api/relay/unclaimed-chats/${chat.id}/binding`)
      .send({ agentId: 'agent-a', bridge: true });

    expect(res.status).toBe(201);
    expect(res.body.bridgeError).toMatch(/not available/i);
    expect(res.body.binding.bridge).toBe('off');
    expect(store.getById(chat.id)?.status).toBe('claimed');
  });

  it('a broadcast sighting refuses the bridge but the claim still stands', async () => {
    const lifecycle = fakeLifecycle(bindingStore);
    const app = createApp(lifecycle);
    const chat = store.recordSighting({
      adapterId: 'tg-bot',
      chatId: '777',
      channelType: 'group',
      chatKind: 'group',
      platformChatType: 'channel',
    }).chat;

    const res = await request(app)
      .post(`/api/relay/unclaimed-chats/${chat.id}/binding`)
      .send({ agentId: 'agent-a', bridge: true });

    expect(res.status).toBe(201);
    expect(res.body.bridgeError).toMatch(/broadcast channel/i);
    expect(lifecycle.bridge).not.toHaveBeenCalled();
    expect(res.body.binding.bridge).toBe('off');
    expect(store.getById(chat.id)?.status).toBe('claimed');
  });

  // DOR-883: a group's "Join" claims with bridge: true, and the room it mints
  // must be titled from the platform's own group name — not the numeric chat
  // id the DM path falls back to (`title: '123'` above, unaffected: a DM
  // sighting carries no `chatTitle`).
  it('DOR-883: a group bridge titles the room from the sighting chatTitle, not the raw chat id', async () => {
    const lifecycle = fakeLifecycle(bindingStore, { roomId: 'room-77' });
    const app = createApp(lifecycle);
    const chat = store.recordSighting({
      adapterId: 'tg-bot',
      chatId: '555',
      channelType: 'group',
      chatKind: 'group',
      platformChatType: 'supergroup',
      chatTitle: 'Release train',
    }).chat;

    const res = await request(app)
      .post(`/api/relay/unclaimed-chats/${chat.id}/binding`)
      .send({ agentId: 'agent-a', bridge: true });

    expect(res.status).toBe(201);
    expect(lifecycle.bridge).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Release train',
        chatType: 'supergroup',
        channelType: 'group',
      })
    );
  });
});

/**
 * The group-add claim flow's "Leave" action (DOR-883, spec §12,
 * design-decisions D-3 item 4) — a real platform removal, distinct from
 * Ignore (a mute) and separate from Block's own row semantics, which this
 * reuses to dismiss the card once the platform call succeeds.
 */
describe('unclaimed-chats router — Leave (DOR-883)', () => {
  const target = swappableServer();
  let db: Db;
  let tmpDir: string;
  let bindingStore: BindingStore;
  let store: UnclaimedChatStore;

  beforeEach(async () => {
    db = createDb(':memory:');
    runMigrations(db);
    tmpDir = mkdtempSync(join(tmpdir(), 'dorkos-unclaimed-leave-'));
    bindingStore = new BindingStore(tmpDir);
    await bindingStore.init();
    store = new UnclaimedChatStore(db);
  });

  afterEach(async () => {
    await bindingStore.shutdown();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  function createApp(leaveChat?: (adapterId: string, chatId: string) => Promise<void>) {
    return target.mount(claimFeed({ store, bindingStore, ...(leaveChat && { leaveChat }) }));
  }

  it('calls the adapter leave, then dismisses the card, writing no binding', async () => {
    const leaveChat = vi.fn().mockResolvedValue(undefined);
    const app = createApp(leaveChat);
    const chat = store.recordSighting({
      adapterId: 'tg-bot',
      chatId: '555',
      channelType: 'group',
      chatKind: 'group',
      platformChatType: 'supergroup',
    }).chat;

    const res = await request(app).post(`/api/relay/unclaimed-chats/${chat.id}/leave`);

    expect(res.status).toBe(204);
    expect(leaveChat).toHaveBeenCalledWith('tg-bot', '555');
    expect(store.getById(chat.id)?.status).toBe('blocked');
    // No binding, no room — leaving creates neither.
    expect(bindingStore.getAll()).toHaveLength(0);
  });

  it('leaves the card untouched when the platform call fails — no false "handled"', async () => {
    const leaveChat = vi.fn().mockRejectedValue(new Error('Telegram: bot was already kicked'));
    const app = createApp(leaveChat);
    const chat = store.recordSighting({
      adapterId: 'tg-bot',
      chatId: '555',
      channelType: 'group',
      chatKind: 'group',
    }).chat;

    const res = await request(app).post(`/api/relay/unclaimed-chats/${chat.id}/leave`);

    expect(res.status).toBe(500);
    expect(res.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(res.body.code).toBe('internal_error');
    // A fixed sentence: the platform's own words go to the log, never the answer.
    expect(res.body.detail).toBe('Couldn’t leave that chat. Try again.');
    expect(JSON.stringify(res.body)).not.toMatch(/already kicked/i);
    // The row is unchanged — still pending, not silently dismissed.
    expect(store.getById(chat.id)?.status).toBe('pending');
  });

  it('501s when no adapter can leave a chat on this install', async () => {
    const app = createApp(undefined);
    const chat = store.recordSighting({
      adapterId: 'tg-bot',
      chatId: '555',
      channelType: 'group',
      chatKind: 'group',
    }).chat;

    const res = await request(app).post(`/api/relay/unclaimed-chats/${chat.id}/leave`);

    expect(res.status).toBe(501);
    expect(store.getById(chat.id)?.status).toBe('pending');
  });

  it('404s for an unknown chat id', async () => {
    const leaveChat = vi.fn().mockResolvedValue(undefined);
    const app = createApp(leaveChat);
    const res = await request(app).post('/api/relay/unclaimed-chats/does-not-exist/leave');
    expect(res.status).toBe(404);
    expect(leaveChat).not.toHaveBeenCalled();
  });
});
