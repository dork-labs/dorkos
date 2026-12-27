/**
 * A chat-route write that widens what a route may do, or points it at another
 * chat or agent, waits for the owner to confirm it's them (DOR-4355). Since A1
 * ruling R6 it goes through the widening door (`relay.widen_binding`); the plain
 * doors refuse it whole, naming that door. The reverse of each, and a rename,
 * answer at once on the plain doors.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { BindingStore } from '../../services/relay/binding-store.js';
import { UnclaimedChatStore } from '../../services/relay/unclaimed-chat-store.js';
import { claimChatDomain } from '../../services/relay/claim-feed/claim-chat.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { frontDoorStepUpHarness } from './front-door-step-up-harness.js';
import { capabilityGroup } from '../../http/__tests__/capability-group.js';
import { relaySetupReadDomain } from '../../services/relay/setup-reads/relay-setup-read-capabilities.js';
import { relayMessageAgentToolsDomain } from '../../services/relay/agent-tools/relay-message-capabilities.js';
import { composeRegistry, type CapabilityDeps } from '../../services/core/capabilities/index.js';
import { noopLogger } from '@dorkos/shared/logger';

const WIDEN = '/api/relay/bindings/widenings';

describe('chat route confirmation', () => {
  let dir: string;
  let store: BindingStore;
  let bindingId: string;
  const manager = {
    resolveAdapterName: vi.fn(() => 'Northwind Telegram'),
    getManifest: vi.fn(() => undefined),
    getAdapter: vi.fn(() => ({ id: 'tg', config: { id: 'tg', label: 'Northwind Telegram' } })),
    getBindingStore: vi.fn(() => store),
    getBindingRouter: vi.fn(() => undefined),
    getBridgeLifecycle: vi.fn(() => undefined),
    getMeshCore: vi.fn(() => ({ getProjectPath: () => '/made-up/agents/northwind' })),
  };
  const deps: Partial<CapabilityDeps> = {
    relaySetupReadDeps: { adapterManager: manager as never },
  };
  const owner = frontDoorStepUpHarness(() => [
    capabilityGroup(relaySetupReadDomain, deps),
    capabilityGroup(relayMessageAgentToolsDomain, {
      ...deps,
      runningServices: () => new Set(['chat-connections'] as const),
    }),
  ]);

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'dorkos-binding-step-up-'));
    store = new BindingStore(dir);
    await store.init();
    bindingId = (await store.create({ adapterId: 'tg', agentId: 'agent-a', chatId: '123' })).id;
  });
  afterEach(async () => {
    await store.shutdown();
    rmSync(dir, { recursive: true, force: true });
  });

  it.each([
    ['a looser permission mode', { permissionMode: 'bypassPermissions' }],
    ['letting it start chats', { canInitiate: true }],
    ['clearing its chat filter', { chatId: null }],
    ['pointing it at another chat', { chatId: '456' }],
  ])('refuses %s whole on the plain door, and holds it on the widening door', async (_l, patch) => {
    const before = JSON.stringify(store.getById(bindingId));
    const plain = await owner
      .call('patch', `/api/relay/bindings/${bindingId}`, 'own-tunnel')
      .send({ ...patch, label: 'Renamed too' });
    expect(plain.status).toBe(403);
    expect(plain.body).toMatchObject({ code: 'chat_route_widens' });
    expect(plain.body.detail).toContain(`POST ${WIDEN}`);
    expect(JSON.stringify(store.getById(bindingId))).toBe(before);

    const held = await owner.call('post', WIDEN, 'own-tunnel').send({ bindingId, ...patch });
    expect(held.status).toBe(428);
    expect(JSON.stringify(store.getById(bindingId))).toBe(before);
    expect((await owner.confirm(held.body.heldActionId, 'own-tunnel', true)).body.code).toBe(
      'held_by_another_browser'
    );
    expect(JSON.stringify(store.getById(bindingId))).toBe(before);
    expect((await owner.confirm(held.body.heldActionId, 'own-tunnel')).body).toMatchObject({
      ok: true,
      status: 200,
    });
    expect(JSON.stringify(store.getById(bindingId))).not.toBe(before);
  });

  // A confirm lands only on the route the sheet showed (DOR-4978, as every front-door hold).
  it.each([
    ['turning it on', { enabled: false }, { enabled: true }],
    ['letting it receive', { canReceive: false }, { canReceive: true }],
    ['letting it reply', { canReply: false }, { canReply: true }],
    ['changing its kind of chat', { channelType: 'dm' }, { channelType: 'group' }],
    ['making it a room channel', {}, { bridge: 'room' }],
    ['naming a room', {}, { roomId: 'room-1' }],
  ])('holds %s alone on the widening door until the owner confirms', async (_l, narrow, patch) => {
    await store.update(bindingId, narrow as never);
    const before = JSON.stringify(store.getById(bindingId));
    const held = await owner.call('post', WIDEN, 'own-tunnel').send({ bindingId, ...patch });
    expect(held.status).toBe(428);
    expect(JSON.stringify(store.getById(bindingId))).toBe(before);
    const done = await owner.confirm(held.body.heldActionId, 'own-tunnel');
    expect(done.body).toMatchObject({ ok: true, status: 200 });
    expect(store.getById(bindingId)).toMatchObject(patch);
  });

  // A stored route keeps its connection and the chat kind its claim recorded.
  it.each([
    ['its connection', { adapterId: 'tg-other' }],
    ['its chat kind', { platformChatType: 'channel' }],
  ])('refuses %s on the widening door for a stored route, and changes nothing', async (_l, f) => {
    const before = JSON.stringify(store.getById(bindingId));
    const res = await owner
      .call('post', WIDEN, 'own-tunnel')
      .send({ bindingId, canInitiate: true, ...f });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'invalid_request' });
    expect(JSON.stringify(store.getById(bindingId))).toBe(before);
  });

  it('answers 412 for a confirm on a route changed while the sheet was up', async () => {
    const held = await owner
      .call('post', WIDEN, 'own-tunnel')
      .send({ bindingId, canInitiate: true });
    expect(held.status).toBe(428);
    await store.update(bindingId, { label: 'Renamed meanwhile' });
    const done = await owner.confirm(held.body.heldActionId, 'own-tunnel');
    expect(done.body).toMatchObject({ status: 412, result: { code: 'precondition_failed' } });
    expect(store.getById(bindingId)?.canInitiate).toBe(false);
  });

  // Security S5 on DOR-4355 M3: a change read as free must still be free when it lands.
  it('answers 412 for a free change judged on a route the person narrowed meanwhile', async () => {
    const narrowed = store.getById(bindingId)!;
    expect(narrowed.canInitiate).toBe(false);
    // The read the door judges on is from before the person took "start chats" away.
    vi.spyOn(store, 'getById').mockReturnValueOnce({ ...narrowed, canInitiate: true });
    const res = await owner
      .call('patch', `/api/relay/bindings/${bindingId}`, 'own-tunnel')
      .send({ canInitiate: true });
    expect(res.status).toBe(412);
    expect(res.body).toMatchObject({
      code: 'precondition_failed',
      detail: 'That chat route changed since you looked. Try again.',
    });
    expect(store.getById(bindingId)?.canInitiate).toBe(false);
  });

  it('refuses a new route that starts looser than the defaults, and holds it on the widening door', async () => {
    const wide = { adapterId: 'tg', agentId: 'agent-a', chatId: '789', canInitiate: true };
    const plain = await owner.call('post', '/api/relay/bindings', 'own-tunnel').send(wide);
    expect(plain.status).toBe(403);
    expect(plain.body.code).toBe('chat_route_widens');
    const held = await owner.call('post', WIDEN, 'own-tunnel').send(wide);
    expect(held.status).toBe(428);
    expect(store.getAll()).toHaveLength(1);
    expect((await owner.confirm(held.body.heldActionId, 'own-tunnel')).body).toMatchObject({
      ok: true,
      status: 200,
    });
    expect(store.getAll()).toHaveLength(2);
  });

  it('holds pointing a route at another agent', async () => {
    const plain = await owner
      .call('patch', `/api/relay/bindings/${bindingId}`, 'own-tunnel')
      .send({ agentId: 'agent-b' });
    expect(plain.body.code).toBe('chat_route_widens');
    const held = await owner
      .call('post', WIDEN, 'own-tunnel')
      .send({ bindingId, agentId: 'agent-b' });
    expect(held.status).toBe(428);
    expect(store.getById(bindingId)?.agentId).toBe('agent-a');
    expect((await owner.confirm(held.body.heldActionId, 'own-tunnel')).body).toMatchObject({
      ok: true,
      status: 200,
    });
    expect(store.getById(bindingId)?.agentId).toBe('agent-b');
  });

  it('holds a move to the agent it already reaches, as the move door always did', async () => {
    const held = await owner
      .call('post', WIDEN, 'own-tunnel')
      .send({ bindingId, agentId: 'agent-a' });
    expect(held.status).toBe(428);
  });

  it('refuses an agent a move, with no confirm card, and changes nothing', async () => {
    const res = await owner
      .call('post', WIDEN, 'own-tunnel')
      .set('X-DorkOS-Agent', 'made-up-unknown-token')
      .send({ bindingId, agentId: 'agent-b' });
    expect(res.status).toBe(403);
    expect(res.body.heldActionId).toBeUndefined();
    expect(store.getById(bindingId)?.agentId).toBe('agent-a');
  });

  // The mount reads the input before any hold: a malformed move is refused, and moves nothing.
  it('refuses { agentId: null } as a malformed move, and moves nothing', async () => {
    const res = await owner.call('post', WIDEN, 'own-tunnel').send({ bindingId, agentId: null });
    expect(res.status).toBe(400);
    expect(store.getById(bindingId)?.agentId).toBe('agent-a');
  });

  it.each([
    ['a differently spelled key', '{"AgentId":"agent-b"}'],
    ['a key under __proto__', '{"__proto__":{"agentId":"agent-b"}}'],
  ])('moves nothing for %s', async (_label, raw) => {
    const res = await owner
      .call('patch', `/api/relay/bindings/${bindingId}`, 'own-tunnel')
      .set('Content-Type', 'application/json')
      .send(raw);
    expect(res.status).not.toBe(428);
    expect(store.getById(bindingId)?.agentId).toBe('agent-a');
  });

  it.each([
    ['the plain door', (id: string) => [`/api/relay/bindings/${id}`, 'patch', {}] as const],
    ['the widening door', (id: string) => [WIDEN, 'post', { bindingId: id }] as const],
  ])('refuses agentId sent with any other change on %s, and changes nothing', async (_l, door) => {
    const [url, method, extra] = door(bindingId);
    const res = await owner
      .call(method, url, 'own-tunnel')
      .send({ ...extra, agentId: 'agent-b', label: 'Northwind support' });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({
      code: 'invalid_request',
      detail: 'Send agentId on its own to move a chat route, with no other change.',
    });
    expect(store.getById(bindingId)).toMatchObject({ agentId: 'agent-a' });
  });

  it.each([
    ['a rename', { label: 'Northwind support' }],
    ['a stricter mode', { permissionMode: 'plan' }],
    ['turning replies off', { canReply: false }],
  ])('answers %s at once on the plain door', async (_label, patch) => {
    const res = await owner
      .call('patch', `/api/relay/bindings/${bindingId}`, 'own-tunnel')
      .send(patch);
    expect(res.status).toBe(200);
    expect(res.body.heldActionId).toBeUndefined();
  });

  it('answers a narrowing sent to the widening door at once', async () => {
    const res = await owner.call('post', WIDEN, 'own-tunnel').send({ bindingId, canReply: false });
    expect(res.status).toBe(200);
    expect(store.getById(bindingId)?.canReply).toBe(false);
  });

  it('answers a new route with the defaults at once', async () => {
    const res = await owner
      .call('post', '/api/relay/bindings', 'own-tunnel')
      .send({ adapterId: 'tg', agentId: 'agent-a', chatId: '789' });
    expect(res.status).toBe(201);
    expect(store.getAll()).toHaveLength(2);
  });
});

describe('claiming a chat', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dorkos-claim-step-up-'));
  const bindings = new BindingStore(dir);
  let chats: UnclaimedChatStore;
  const owner = frontDoorStepUpHarness(() => {
    chats = new UnclaimedChatStore(owner.db());
    const deps = { claimChatDeps: { store: chats, bindingStore: bindings } };
    return [
      capabilityGroup(claimChatDomain, deps),
      {
        path: '/api/capabilities',
        routes: createCapabilitiesInvokeRoutes(
          composeRegistry([claimChatDomain], { logger: noopLogger, ...deps })
        ),
      },
    ];
  });
  beforeAll(() => bindings.init());
  afterAll(async () => {
    await bindings.shutdown();
    rmSync(dir, { recursive: true, force: true });
  });

  it('holds a claim that starts looser than the default, and answers one that does not', async () => {
    const first = chats.recordSighting({ adapterId: 'tg', chatId: '111', chatKind: 'dm' }).chat;
    const held = await owner
      .call('post', `/api/relay/unclaimed-chats/${first.id}/binding`, 'own-tunnel')
      .send({ agentId: 'agent-a', permissionMode: 'bypassPermissions' });
    expect(held.status).toBe(428);
    expect(bindings.getAll()).toHaveLength(0);
    expect((await owner.confirm(held.body.heldActionId, 'own-tunnel')).body).toMatchObject({
      ok: true,
    });
    expect(bindings.getAll()).toHaveLength(1);

    const second = chats.recordSighting({ adapterId: 'tg', chatId: '222', chatKind: 'dm' }).chat;
    const plain = await owner
      .call('post', `/api/relay/unclaimed-chats/${second.id}/binding`, 'own-tunnel')
      .send({ agentId: 'agent-a' });
    expect(plain.body.heldActionId).toBeUndefined();
    expect(bindings.getAll()).toHaveLength(2);
  });

  const LOOSE = { agentId: 'agent-a', permissionMode: 'bypassPermissions' };
  const doors = [
    ['its own path', (id: string) => [`/api/relay/unclaimed-chats/${id}/binding`, LOOSE] as const],
    [
      '/invoke',
      (id: string) => ['/api/capabilities/relay.claim_chat/invoke', { id, claim: LOOSE }] as const,
    ],
  ] as const;

  it.each(doors)('holds a looser claim on %s before it looks the chat up', async (_l, door) => {
    const [url, body] = door('no-such-chat');
    const held = await owner.call('post', url, 'own-tunnel').send(body);
    expect(held.status).toBe(428);
    // The chat is looked up when the confirmed claim runs.
    expect((await owner.confirm(held.body.heldActionId, 'own-tunnel')).body).toMatchObject({
      status: 404,
    });
  });

  it.each(doors)('refuses an agent a looser claim on %s, with no confirm', async (_l, door) => {
    const before = bindings.getAll().length;
    const chat = chats.recordSighting({ adapterId: 'tg', chatId: '333', chatKind: 'dm' }).chat;
    const [url, body] = door(chat.id);
    const res = await owner
      .call('post', url, 'own-tunnel')
      .set('X-DorkOS-Agent', 'made-up-unknown-token')
      .send(body);
    expect(res.status).toBe(403);
    expect(res.body.heldActionId).toBeUndefined();
    expect(bindings.getAll()).toHaveLength(before);
  });

  it('lets an agent claim at the default mode on both doors', async () => {
    const claim = { agentId: 'agent-a' };
    for (const [chatId, door] of [
      ['555', (id: string) => [`/api/relay/unclaimed-chats/${id}/binding`, claim] as const],
      [
        '666',
        (id: string) => ['/api/capabilities/relay.claim_chat/invoke', { id, claim }] as const,
      ],
    ] as const) {
      const chat = chats.recordSighting({ adapterId: 'tg', chatId, chatKind: 'dm' }).chat;
      const [url, body] = door(chat.id);
      const res = await owner
        .call('post', url, 'own-tunnel')
        .set('X-DorkOS-Agent', 'made-up-unknown-token')
        .send(body);
      expect(res.body.binding).toMatchObject({ chatId, agentId: 'agent-a' });
      expect(chats.getById(chat.id)?.status).toBe('claimed');
    }
  });

  it('refuses a claim from the network on its own path and on /invoke', async () => {
    const chat = chats.recordSighting({ adapterId: 'tg', chatId: '444', chatKind: 'dm' }).chat;
    for (const [url, body] of [
      [`/api/relay/unclaimed-chats/${chat.id}/binding`, { agentId: 'agent-a' }],
      ['/api/capabilities/relay.claim_chat/invoke', { id: chat.id, claim: { agentId: 'agent-a' } }],
    ] as const) {
      const res = await owner.call('post', url, 'lan').send(body);
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('not_from_network');
    }
    expect(chats.getById(chat.id)?.status).toBe('pending');
  });
});
