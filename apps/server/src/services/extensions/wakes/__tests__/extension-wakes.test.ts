/**
 * `ctx.wakes` on the host (spec `one-wake-and-watchers` §7.2, O8): who gets it,
 * every refusal of `register` (P4, P15, the run rule), the limits through it
 * (P14), and that one mini app can never fire or stop another's watch (P3).
 * The real wake store over real SQLite, the real open-call table and the real
 * tool binding; only the reach rule and the chat's live run are stand-ins.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { ExtensionManifestSchema, type ExtensionManifest } from '@dorkos/extension-api';
import { checkDeclaredTools } from '@dorkos/extension-api/tool-check';
import type { ExtensionToolCall, WakesApi } from '@dorkos/extension-api/server';
import { noopLogger } from '@dorkos/shared/logger';
import { EffectStore } from '../../../runs/effects/effect-store.js';
import { WakeStore } from '../../../runs/wakes/wake-store.js';
import { composeRegistry } from '../../../core/capabilities/registry.js';
import { wireExtensionWakes } from '../../../../startup/steps/capability-wiring/extension-wakes.js';
import { closeCall, openCall } from '../../agent-tools/open-calls.js';
import { createToolBinding, RunningExtensionTools } from '../../agent-tools/tool-binding.js';
import type { ChatReachRefusal } from '../../agent-send/chat-reach.js';
import { createWakesPortSlot, extensionWakes, type ExtensionWakesPort } from '../wake-port.js';
import { createExtensionWakes } from '../extension-wakes.js';

const APP = 'pr-pal';
const OTHER = 'other-pal';
const CHAT = 'chat-demo-1';
const DAY = 24 * 60 * 60_000;

/** The chat's live run, by chat; a test moves it to end or replace a turn. */
const live = new Map<string, string>();
/** What the reach rule answers, by chat. */
const unreachable = new Map<string, ChatReachRefusal>();
let current: ExtensionWakesPort;
let wakes: WakeStore;

// The server's one slot points at each test's own store, so the open-call table
// reads the run through it as it does in the server.
beforeAll(() =>
  extensionWakes.set({
    register: (...a) => current.register(...a),
    fire: (i) => current.fire(i),
    cancel: (...a) => current.cancel(...a),
    get: (...a) => current.get(...a),
    list: (...a) => current.list(...a),
    endForRemovedApp: (i) => current.endForRemovedApp(i),
    liveRunOf: (s) => current.liveRunOf(s),
  })
);

beforeEach(() => {
  const db = createTestDb();
  wakes = new WakeStore(db, { effects: new EffectStore(db) });
  // The port as startup wires it, over this test's own store.
  const slot = createWakesPortSlot();
  wireExtensionWakes(
    {
      wakes,
      store: { liveRunOf: (id) => (live.has(id) ? ({ id: live.get(id) } as never) : undefined) },
    },
    slot,
    () => undefined
  );
  current = slot.get()!;
  live.clear();
  unreachable.clear();
  live.set(CHAT, 'run-1');
});

const open: string[] = [];
afterEach(() => {
  for (const id of open.splice(0)) closeCall(id);
});

/** A manifest that runs separately, with these `allow` lists and runtime. */
function manifest(over: { runtime?: string; wakes?: boolean; registersWatches?: boolean } = {}) {
  return ExtensionManifestSchema.parse({
    id: APP,
    name: 'PR Pal',
    version: '1.0.0',
    serverCapabilities: {
      serverEntry: './server.ts',
      ...(over.runtime === 'in-process'
        ? {}
        : { runtime: 'subprocess', allow: { wakes: over.wakes ?? true } }),
    },
    tools: [
      {
        name: 'watch_thing',
        title: 'Watch a thing',
        description: 'Wakes this chat when the thing changes.',
        tier: 'act',
        inputSchema: {
          type: 'object',
          properties: { thing: { type: 'string' } },
          additionalProperties: false,
        },
        approvalDisplayFields: ['thing'],
        ...(over.registersWatches === false ? {} : { registersWatches: true }),
      },
      {
        name: 'look',
        title: 'Look',
        description: 'Looks.',
        tier: 'observe',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      },
    ],
  });
}

function api(m: ExtensionManifest = manifest(), extensionId = APP): WakesApi {
  const made = createExtensionWakes({
    extensionId,
    appName: 'PR Pal',
    manifest: m,
    reach: async (_ext, chat) => unreachable.get(chat) ?? null,
  });
  if (!made) throw new Error('expected ctx.wakes');
  return made;
}

/** A live call to `tool`, from `sessionId`, opened while that chat's live run is what it is now. */
function call(
  tool = 'watch_thing',
  sessionId: string | undefined = CHAT,
  extensionId = APP
): string {
  const id = openCall({ extensionId, toolName: tool, sessionId, agentId: 'agent-demo' });
  open.push(id);
  return id;
}

const label = 'PR #123 in acme/site';

/** The code a call refuses with. */
async function code(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p;
    return undefined;
  } catch (err) {
    return (err as { code?: string }).code ?? String(err);
  }
}

describe('who gets ctx.wakes', () => {
  // Purpose (Security, PR 3): never wake chats on a grant no person was shown.
  it('is only for a copy that runs separately and declares allow.wakes', () => {
    const reach = async () => null;
    const base = { extensionId: APP, appName: 'PR Pal', reach };
    expect(
      createExtensionWakes({ ...base, manifest: manifest({ runtime: 'in-process' }) })
    ).toBeUndefined();
    expect(createExtensionWakes({ ...base, manifest: manifest({ wakes: false }) })).toBeUndefined();
    expect(createExtensionWakes({ ...base, manifest: manifest() })).toBeDefined();
  });

  // Purpose: an in-process copy whose manifest says allow.wakes and marks a watch tool gets none.
  it('gives no ctx.wakes to an in-process copy that claims allow.wakes and a watch tool', () => {
    const inProcess = {
      ...manifest(),
      serverCapabilities: { serverEntry: './server.ts', allow: { wakes: true } },
    } as unknown as ExtensionManifest;
    expect(
      createExtensionWakes({ extensionId: APP, appName: 'PR Pal', manifest: inProcess })
    ).toBeUndefined();
  });
});

describe('register', () => {
  // Purpose: the happy path: a watch for the calling chat, by its key, never naming it.
  it('registers a watch for the chat whose call asked, once', async () => {
    const watch = await api().register({ callId: call(), label, watches: 'acme/site#123' });
    expect(watch).toMatchObject({ label, state: 'active', fireCount: 0 });
    expect(watch).not.toHaveProperty('sessionId');
    expect(wakes.get(watch.id)).toMatchObject({ sessionId: CHAT, askedByRunId: 'run-1' });
  });

  // Purpose: P4, every refusal, and nothing saved for any.
  it('refuses every call that isn’t a live, unused watch call with a chat (P4)', async () => {
    const ended = call();
    closeCall(ended);
    const theirs = call('watch_thing', CHAT, OTHER);
    const twice = call();
    expect(await code(api().register({ label } as never))).toBe('call_ended');
    expect(await code(api().register({ callId: ended, label }))).toBe('call_ended');
    expect(await code(api().register({ callId: theirs, label }))).toBe('call_ended');
    expect(await code(api().register({ callId: 'nope', label }))).toBe('call_ended');
    expect(await code(api().register({ callId: twice, label }))).toBeUndefined();
    expect(await code(api().register({ callId: twice, label }))).toBe('call_used');
    expect(await code(api().register({ callId: call('watch_thing', ''), label }))).toBe('no_chat');
    expect(await code(api().register({ callId: call('look'), label }))).toBe('not_a_watch_tool');
    expect(wakes.list({})).toHaveLength(1);
  });

  // Purpose: the architect's run rule, all four cases, failing closed.
  it('registers only while the run the call opened in is still the chat’s live run', async () => {
    const same = call();
    expect(await code(api().register({ callId: same, label }))).toBeUndefined();

    const endedRun = call();
    live.delete(CHAT);
    expect(await code(api().register({ callId: endedRun, label }))).toBe('call_ended');

    live.set(CHAT, 'run-1');
    const nextTurn = call();
    live.set(CHAT, 'run-2');
    expect(await code(api().register({ callId: nextTurn, label }))).toBe('call_ended');

    live.delete(CHAT);
    const noRun = call();
    live.set(CHAT, 'run-3');
    expect(await code(api().register({ callId: noRun, label }))).toBe('call_ended');
    expect(wakes.list({})).toHaveLength(1);
  });

  // Purpose: a refused register gives its claim back; only a saved one uses the call.
  it('refuses a chat the reach rule refuses, and saves nothing', async () => {
    unreachable.set(CHAT, 'not_reachable');
    const id = call();
    expect(await code(api().register({ callId: id, label }))).toBe('chat_not_wakeable');
    unreachable.clear();
    expect(await code(api().register({ callId: id, label }))).toBeUndefined();
  });

  // Purpose: P15, the deadline rules through ctx.
  it('takes seven days by default and refuses past thirty or in the past (P15)', async () => {
    const now = Date.now();
    const watch = await api().register({ callId: call(), label });
    expect(Math.abs(watch.notAfter - (now + 7 * DAY))).toBeLessThan(60_000);
    expect(await code(api().register({ callId: call(), label, notAfter: now + 31 * DAY }))).toBe(
      'invalid_input'
    );
    expect(await code(api().register({ callId: call(), label, notAfter: now - 1 }))).toBe(
      'invalid_input'
    );
  });

  // Purpose: P14 through ctx: a chat's limit, a long label.
  it('refuses a 21st watch in a chat and an 81-character label (P14)', async () => {
    for (let i = 0; i < 20; i++) await api().register({ callId: call(), label: `${label} ${i}` });
    expect(await code(api().register({ callId: call(), label }))).toBe('limit_reached');
    expect(await code(api().register({ callId: call(), label: 'x'.repeat(81) }))).toBe(
      'invalid_input'
    );
  });
});

describe('register while the reach rule is still answering', () => {
  /** A reach rule held open until the test lets it answer. */
  function heldReach() {
    let answer!: () => void;
    const gate = new Promise<void>((resolve) => (answer = resolve));
    const made = createExtensionWakes({
      extensionId: APP,
      appName: 'PR Pal',
      manifest: manifest(),
      reach: async () => {
        await gate;
        return null;
      },
    })!;
    return { made, answer };
  }

  // Purpose: the call or its turn can end during the await; register checks again after it.
  it('refuses when the call ends or the turn changes while it waits', async () => {
    const closing = heldReach();
    const id = call();
    const pending = code(closing.made.register({ callId: id, label }));
    closeCall(id);
    closing.answer();
    expect(await pending).toBe('call_ended');

    const moving = heldReach();
    const pending2 = code(moving.made.register({ callId: call(), label }));
    live.set(CHAT, 'run-2');
    moving.answer();
    expect(await pending2).toBe('call_ended');
    expect(wakes.list({})).toEqual([]);
  });

  // Purpose: the claim is taken before the await, so two registers at once on one call save one.
  it('saves one watch for two registers racing on one call', async () => {
    const racing = heldReach();
    const id = call();
    const both = [
      code(racing.made.register({ callId: id, label })),
      code(racing.made.register({ callId: id, label })),
    ];
    racing.answer();
    expect((await Promise.all(both)).sort()).toEqual(['call_used', undefined].sort());
    expect(wakes.list({})).toHaveLength(1);
  });
});

describe('list by id', () => {
  // Purpose: an old watch is found by id however many newer ones the app has made since.
  it('finds an old active watch behind more than 500 newer ones', async () => {
    const old = await api().register({ callId: call(), label });
    for (let i = 0; i < 500; i++) {
      const newer = await api().register({ callId: call(), label: `${label} ${i}` });
      await api().cancel({ registrationId: newer.id });
    }
    expect((await api().list({ registrationIds: [old.id] })).map((w) => w.state)).toEqual([
      'active',
    ]);
  }, 30_000);
});

describe('a call that threw', () => {
  // Purpose (Security, PR 3): the binding closes the call however it ends, so its id is dead.
  it('answers call_ended for the callId of a handler that threw', async () => {
    const registry = composeRegistry([], { logger: noopLogger });
    const binding = createToolBinding(APP, checkDeclaredTools(manifest()));
    let seen: ExtensionToolCall | undefined;
    binding.api.handle('watch_thing', (_input, c) => {
      seen = c;
      throw new Error('the tide is out');
    });
    binding.api.handle('look', () => 'ok');
    const { handled } = binding.seal();
    new RunningExtensionTools(APP, 'PR Pal', handled, []).contribute(registry);
    await registry.invoke('ext_pr_pal.watch_thing', {}, { sessionId: CHAT }).catch(() => undefined);
    expect(seen?.callId).toBeDefined();
    expect(await code(api().register({ callId: seen!.callId, label }))).toBe('call_ended');
  });
});

describe('fire, cancel and list', () => {
  // Purpose: P3: another app's watch and a made-up one answer alike, and nothing changes.
  it('answers not_found for another app’s watch and an unknown one (P3)', async () => {
    const theirs = await api(manifest(), OTHER).register({
      callId: call('watch_thing', CHAT, OTHER),
      label,
    });
    for (const id of [theirs.id, 'made-up']) {
      expect(await code(api().fire({ registrationId: id, eventId: 'e1', text: 'x' }))).toBe(
        'not_found'
      );
      expect(await code(api().cancel({ registrationId: id }))).toBe('not_found');
    }
    expect(wakes.get(theirs.id)).toMatchObject({ state: 'active', fireCount: 0 });
  });

  // Purpose: one event id is one wake; a stop is told once; an ended one answers as it is.
  it('fires once per event, stops, and lists only its own', async () => {
    const watch = await api().register({ callId: call(), label });
    const first = await api().fire({ registrationId: watch.id, eventId: 'e1', text: 'Merged.' });
    const again = await api().fire({ registrationId: watch.id, eventId: 'e1', text: 'Merged.' });
    expect(first.status).toBe('saved');
    expect(again).toEqual({ status: 'repeat', fireId: first.fireId });
    expect(
      await code(api().fire({ registrationId: watch.id, eventId: 'dorkos.x', text: 'x' }))
    ).toBe('invalid_input');
    expect(await api().cancel({ registrationId: watch.id })).toMatchObject({
      state: 'cancelled',
      endedBy: 'app',
    });
    expect(await api().cancel({ registrationId: watch.id })).toMatchObject({ state: 'cancelled' });
    expect(await code(api().fire({ registrationId: watch.id, eventId: 'e2', text: 'x' }))).toBe(
      'ended'
    );
    await api(manifest(), OTHER).register({ callId: call('watch_thing', CHAT, OTHER), label });
    expect((await api().list()).map((w) => w.id)).toEqual([watch.id]);
    expect((await api().list({ registrationIds: [watch.id, 'made-up'] })).map((w) => w.id)).toEqual(
      [watch.id]
    );
    expect(await api().list({ state: 'active' })).toEqual([]);
  });
});
