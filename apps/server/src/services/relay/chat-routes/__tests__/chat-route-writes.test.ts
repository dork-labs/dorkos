/**
 * The chat route writes both doors run (A1 ruling R6), against a real store:
 * adding a route (the rows `binding_create`'s own handler had), refusing a
 * wider one whole, changing and moving one, and the guard a held or free
 * change lands under.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BindingStore } from '../../binding-store.js';
import { CapabilityToolError } from '../../../core/capabilities/capability-definition.js';
import {
  createChatRoute,
  moveChatRoute,
  updateChatRoute,
  type ChatRouteManager,
  type ChatRouteWriteDeps,
} from '../chat-route-writes.js';

let dir: string;
let store: BindingStore;
const record = vi.fn(async () => undefined);
const clearSessionsForBinding = vi.fn(async () => 0);

function writes(overrides: Partial<Record<keyof ChatRouteManager, unknown>> = {}) {
  const manager = {
    getBindingStore: () => store,
    getAdapter: (id: string) =>
      id === 'tg' ? { config: { id: 'tg', label: 'Northwind' } } : undefined,
    getMeshCore: () => ({
      getProjectPath: (id: string) => (id.startsWith('agent-') ? '/made-up' : undefined),
    }),
    getBindingRouter: () => ({ clearSessionsForBinding }),
    getBridgeLifecycle: () => undefined,
    ...overrides,
  } as unknown as ChatRouteManager;
  return { manager, record } satisfies ChatRouteWriteDeps;
}

/** The refusal's code, or `undefined` when it ran. */
async function codeOf(run: Promise<unknown>): Promise<string | undefined> {
  try {
    await run;
    return undefined;
  } catch (err) {
    if (!(err instanceof CapabilityToolError)) throw err;
    return (err.payload as { code: string }).code;
  }
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'dorkos-chat-route-writes-'));
  store = new BindingStore(dir);
  await store.init();
  vi.clearAllMocks();
});
afterEach(async () => {
  await store.shutdown();
  rmSync(dir, { recursive: true, force: true });
});

describe('adding a chat route', () => {
  it('stores it with the defaults, and records it as the caller', async () => {
    const { binding } = await createChatRoute(
      writes(),
      { adapterId: 'tg', agentId: 'agent-a' },
      {},
      false
    );
    expect(binding).toMatchObject({
      adapterId: 'tg',
      agentId: 'agent-a',
      sessionStrategy: 'per-chat',
      label: '',
    });
    expect(store.getAll()).toHaveLength(1);
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'created', adapterName: 'Northwind' }),
      {}
    );
  });

  it('passes its optional fields to the store', async () => {
    const { binding } = await createChatRoute(
      writes(),
      {
        adapterId: 'tg',
        agentId: 'agent-a',
        sessionStrategy: 'stateless',
        chatId: 'chat-123',
        channelType: 'dm',
        label: 'My Binding',
      },
      {},
      false
    );
    expect(binding).toMatchObject({
      sessionStrategy: 'stateless',
      chatId: 'chat-123',
      channelType: 'dm',
      label: 'My Binding',
    });
  });

  it.each(['channel', 'thread'] as const)('refuses a %s route, new or changed', async (kind) => {
    const code = 'RELAY_CHAT_ROUTE_KIND';
    const asked = { adapterId: 'tg', agentId: 'agent-a', channelType: kind };
    expect(await codeOf(createChatRoute(writes(), asked, {}, false))).toBe(code);
    expect(store.getAll()).toHaveLength(0);
    const { id } = await store.create({ adapterId: 'tg', agentId: 'agent-a' });
    expect(await codeOf(updateChatRoute(writes(), id, { channelType: kind }, {}))).toBe(code);
    // One saved earlier keeps its kind when another field changes.
    const saved = await store.create(asked);
    await updateChatRoute(writes(), saved.id, { channelType: kind, label: 'Renamed' }, {});
    expect(store.getById(saved.id)).toMatchObject({ channelType: kind, label: 'Renamed' });
  });

  it('refuses a store failure with a fixed code, never the error’s own words', async () => {
    vi.spyOn(store, 'create').mockRejectedValue(new Error('made-up disk words'));
    const refused = await createChatRoute(
      writes(),
      { adapterId: 'tg', agentId: 'agent-a' },
      {},
      false
    ).catch((err: CapabilityToolError) => err.payload);
    expect(refused).toMatchObject({ code: 'RELAY_CHAT_ROUTE_ADD_FAILED' });
    expect(JSON.stringify(refused)).not.toContain('disk');
  });

  it('refuses a wider route whole on a plain door, and adds it on the widening one', async () => {
    const wide = { adapterId: 'tg', agentId: 'agent-a', canInitiate: true };
    expect(await codeOf(createChatRoute(writes(), wide, {}, false))).toBe(
      'RELAY_CHAT_ROUTE_WIDENS'
    );
    expect(store.getAll()).toHaveLength(0);
    await createChatRoute(writes(), wide, {}, true);
    expect(store.getAll()[0]?.canInitiate).toBe(true);
  });

  it.each([
    [
      'an unknown connection',
      { adapterId: 'made-up', agentId: 'agent-a' },
      'RELAY_CHAT_ROUTE_CONNECTION_UNKNOWN',
    ],
    ['an unknown agent', { adapterId: 'tg', agentId: 'nobody' }, 'RELAY_CHAT_ROUTE_AGENT_UNKNOWN'],
  ])('refuses %s', async (_label, request, code) => {
    expect(await codeOf(createChatRoute(writes(), request, {}, false))).toBe(code);
    expect(store.getAll()).toHaveLength(0);
  });

  it('refuses a chat another route answers, carrying that route', async () => {
    await store.create({ adapterId: 'tg', agentId: 'agent-a', chatId: '1', label: 'First' });
    const refused = await createChatRoute(
      writes(),
      { adapterId: 'tg', agentId: 'agent-b', chatId: '1' },
      {},
      false
    ).catch((err: CapabilityToolError) => err.payload);
    expect(refused).toMatchObject({
      code: 'CHAT_ALREADY_BOUND',
      conflict: { agentId: 'agent-a', label: 'First' },
    });
  });

  it('answers 503 while chat routes start', async () => {
    const starting = writes({ getBindingStore: () => undefined });
    expect(
      await codeOf(createChatRoute(starting, { adapterId: 'tg', agentId: 'agent-a' }, {}, false))
    ).toBe('RELAY_CHAT_ROUTES_STARTING');
  });
});

describe('changing and moving a chat route', () => {
  let id: string;
  beforeEach(async () => {
    id = (await store.create({ adapterId: 'tg', agentId: 'agent-a', chatId: '1' })).id;
  });

  it('changes it while the guard holds, and refuses it once the route moved', async () => {
    await updateChatRoute(writes(), id, { label: 'Renamed' }, {}, () => true);
    expect(store.getById(id)?.label).toBe('Renamed');
    expect(await codeOf(updateChatRoute(writes(), id, { label: 'Again' }, {}, () => false))).toBe(
      'RELAY_CHAT_ROUTE_CHANGED'
    );
    expect(store.getById(id)?.label).toBe('Renamed');
  });

  it('refuses a channel with no single chat', async () => {
    expect(await codeOf(updateChatRoute(writes(), id, { bridge: 'room', chatId: null }, {}))).toBe(
      'RELAY_CHAT_ROUTE_NEEDS_ONE_CHAT'
    );
  });

  it('refuses an id that names no route', async () => {
    expect(await codeOf(updateChatRoute(writes(), 'made-up', { label: 'x' }, {}))).toBe(
      'RELAY_CHAT_ROUTE_NOT_FOUND'
    );
    expect(await codeOf(moveChatRoute(writes(), 'made-up', 'agent-b', {}))).toBe(
      'RELAY_CHAT_ROUTE_NOT_FOUND'
    );
  });

  it('moves it, clears its chats under the old agent, and records the move', async () => {
    await moveChatRoute(writes(), id, 'agent-b', {}, () => true);
    expect(store.getById(id)?.agentId).toBe('agent-b');
    expect(clearSessionsForBinding).toHaveBeenCalledWith(id);
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ kind: 'moved' }), {});
  });

  it('moves nothing once the route changed from what was shown', async () => {
    expect(await codeOf(moveChatRoute(writes(), id, 'agent-b', {}, () => false))).toBe(
      'RELAY_CHAT_ROUTE_CHANGED'
    );
    expect(store.getById(id)?.agentId).toBe('agent-a');
  });
});

describe('turning a chat route into a room channel and back', () => {
  let id: string;
  const unbridge = vi.fn(async (bindingId: string) => {
    await store.update(bindingId, { bridge: 'off', roomId: null });
  });
  /** A lifecycle whose bridge sets the room, then runs `during` as the mint finishes. */
  const lifecycle = (during: () => Promise<void> = async () => undefined) => ({
    bridge: vi.fn(async ({ bindingId }: { bindingId: string }) => {
      await store.update(bindingId, { bridge: 'room', roomId: 'room-1' });
      await during();
      return { id: 'room-1', adopted: false };
    }),
    unbridge,
  });
  beforeEach(async () => {
    id = (await store.create({ adapterId: 'tg', agentId: 'agent-a', chatId: '1' })).id;
  });

  it('turns it off only while the route is still the one judged', async () => {
    await store.update(id, { bridge: 'room', roomId: 'room-1' });
    const deps = writes({ getBridgeLifecycle: () => lifecycle() });
    expect(await codeOf(updateChatRoute(deps, id, { bridge: 'off' }, {}, () => false))).toBe(
      'RELAY_CHAT_ROUTE_CHANGED'
    );
    expect(unbridge).not.toHaveBeenCalled();
    await updateChatRoute(deps, id, { bridge: 'off' }, {}, () => true);
    expect(store.getById(id)?.bridge).toBe('off');
  });

  it('leaves nothing behind when the route moved while its channel was being made', async () => {
    const changedMeanwhile = writes({
      getBridgeLifecycle: () =>
        lifecycle(() => store.update(id, { label: 'Changed' }).then(() => undefined)),
    });
    const unchanged = (current: { label: string }) => current.label === '';
    expect(
      await codeOf(
        updateChatRoute(changedMeanwhile, id, { bridge: 'room', canInitiate: true }, {}, unchanged)
      )
    ).toBe('RELAY_CHAT_ROUTE_CHANGED');
    // Nothing is left behind: the channel is off again, and no field of the change landed.
    expect(store.getById(id)).toMatchObject({ canInitiate: false, bridge: 'off', roomId: null });
  });

  it('writes the change’s other fields after the room when nothing moved', async () => {
    const deps = writes({ getBridgeLifecycle: () => lifecycle() });
    await updateChatRoute(deps, id, { bridge: 'room', canInitiate: true }, {}, () => true);
    expect(store.getById(id)).toMatchObject({
      bridge: 'room',
      roomId: 'room-1',
      canInitiate: true,
    });
  });
});
