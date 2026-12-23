/**
 * What people and agents see of watches (spec `one-wake-and-watchers` §8, O9):
 * `wakes.list` and `wakes.cancel` scoped to an agent's calling chat (P24's
 * store half), the chat's set the stream carries, the nonce match behind
 * "Wake from <App>", and the announcer. Real SQLite; the stream is a fake.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import { noopLogger } from '@dorkos/shared/logger';
import { watcherWakeFenceNonces, type WakeRegistrationView } from '@dorkos/shared/wake-schemas';
import { EffectStore } from '../../effects/effect-store.js';
import {
  CapabilityToolError,
  type CapabilityDeps,
} from '../../../core/capabilities/capability-definition.js';
import type { CapabilityInvocationContext } from '../../../core/capabilities/index.js';
import { AnnouncingWakeStore } from '../wake-announcer.js';
import { wakesDomain } from '../wake-capabilities.js';
import { chatWakesOf, wakeAppsByNonce, wakeViewDeps, type WakeView } from '../wake-view.js';

const MINE = 'chat-demo-mine';
const OTHER = 'chat-demo-other';
const APP = 'demo-watcher';

let db: Db;
let now: number;
let emitted: string[];
let wakes: AnnouncingWakeStore;
let reads: { wakes: AnnouncingWakeStore; wakeView: WakeView };

/** Call one of the domain's capabilities, reading this test's store. */
function call(id: string, input: unknown, context: CapabilityInvocationContext) {
  const capability = wakesDomain.capabilities.find((cap) => cap.id === id)!;
  const deps: CapabilityDeps = { logger: noopLogger, wakeReads: () => reads };
  return capability.invoke(deps, capability.input.parse(input), context);
}
const listWakes = (input: object, context: CapabilityInvocationContext) =>
  call('wakes.list', input, context) as Promise<{
    wakes: WakeRegistrationView[];
    nextCursor: string | null;
  }>;
const cancelWake = (input: object, context: CapabilityInvocationContext) =>
  call('wakes.cancel', input, context) as Promise<WakeRegistrationView>;

/** An agent calling from `chat` through the in-session server. */
const agentIn = (chat: string) => ({ mcpServer: 'in-session' as const, sessionId: chat });

beforeEach(() => {
  db = createTestDb();
  now = Date.parse('2026-12-01T09:00:00.000Z');
  emitted = [];
  const effects = new EffectStore(db, { now: () => now });
  const deps = wakeViewDeps(
    { get: () => undefined },
    () => now,
    (id) => (id === APP ? { name: 'Demo Watcher', on: true } : undefined)
  );
  wakes = new AnnouncingWakeStore(db, {
    now: () => now,
    effects,
    view: (chatKey) => chatWakesOf(db, chatKey, deps),
    emit: (chatKey, view) => {
      view();
      emitted.push(chatKey);
    },
  });
  reads = {
    wakes,
    wakeView: {
      ...deps,
      keyOf: (id) => id,
      chat: (chatKey) => chatWakesOf(db, chatKey, deps),
      appsByNonce: (keys, nonces) => wakeAppsByNonce(db, keys, nonces),
    },
  };
});

const watch = (sessionId: string, label = 'PR #123 in acme/site') =>
  wakes.create({ sessionId, extensionId: APP, label });

/** The code a capability refuses with. */
async function refusal(fn: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await fn();
    return undefined;
  } catch (err) {
    if (err instanceof CapabilityToolError) return (err.payload as { code?: string }).code;
    throw err;
  }
}

describe('wakes.list', () => {
  it('shows an agent only its calling chat, and a person every chat', async () => {
    const mine = watch(MINE);
    watch(OTHER, 'PR #9 in acme/docs');

    const agent = await listWakes({ limit: 50 }, agentIn(MINE));
    expect(agent.wakes.map((row) => row.id)).toEqual([mine.id]);
    expect(agent.wakes[0]).toMatchObject({ appName: 'Demo Watcher', state: 'active' });

    expect((await listWakes({ limit: 50 }, {})).wakes).toHaveLength(2);
    expect((await listWakes({ limit: 50, sessionId: OTHER }, {})).wakes).toHaveLength(1);
  });

  it('refuses an agent that names another chat, and one that comes from no chat', async () => {
    watch(OTHER);
    expect(await refusal(() => listWakes({ limit: 50, sessionId: OTHER }, agentIn(MINE)))).toBe(
      'NOT_YOURS'
    );
    expect(await refusal(() => listWakes({ limit: 50 }, { mcpServer: 'in-session' }))).toBe(
      'NO_CHAT'
    );
  });

  it('pages newest first', async () => {
    const first = watch(MINE, 'First');
    now += 1000;
    const second = watch(MINE, 'Second');
    const page = await listWakes({ limit: 1 }, {});
    expect(page.wakes.map((row) => row.id)).toEqual([second.id]);
    const next = await listWakes({ limit: 1, cursor: page.nextCursor! }, {});
    expect(next.wakes.map((row) => row.id)).toEqual([first.id]);
    expect(next.nextCursor).toBeNull();
  });
});

describe('wakes.cancel', () => {
  it("lets an agent stop its own chat's watch, telling nobody", async () => {
    const mine = watch(MINE);
    const stopped = await cancelWake({ registrationId: mine.id }, agentIn(MINE));
    expect(stopped).toMatchObject({ state: 'cancelled', endedBy: 'agent' });
    // The agent did it: no history line, no ended notice.
    expect(chatWakesOf(db, MINE, reads.wakeView)).toEqual({ watching: [], pending: [], ended: [] });
  });

  it("answers another chat's watch as one that does not exist, and changes nothing", async () => {
    const other = watch(OTHER);
    expect(await refusal(() => cancelWake({ registrationId: other.id }, agentIn(MINE)))).toBe(
      'WAKE_NOT_FOUND'
    );
    expect(await refusal(() => cancelWake({ registrationId: 'no-such' }, agentIn(MINE)))).toBe(
      'WAKE_NOT_FOUND'
    );
    expect(wakes.get(other.id)?.state).toBe('active');
  });

  it('lets a person stop any watch, and the chat is told once', async () => {
    const other = watch(OTHER);
    const stopped = await cancelWake({ registrationId: other.id }, {});
    expect(stopped).toMatchObject({ state: 'cancelled', endedBy: 'person' });
    const view = chatWakesOf(db, OTHER, reads.wakeView);
    expect(view.watching).toEqual([]);
    // The ended notice is one wake with no turn yet, and the history line shows.
    expect(view.pending).toHaveLength(1);
    expect(view.ended).toEqual([
      expect.objectContaining({ id: other.id, endedBy: 'person', label: 'PR #123 in acme/site' }),
    ]);
    // A second stop answers it as it is and writes nothing more.
    expect((await cancelWake({ registrationId: other.id }, {})).state).toBe('cancelled');
    expect(chatWakesOf(db, OTHER, reads.wakeView).pending).toHaveLength(1);
  });
});

describe('the wakes.cancel card', () => {
  /** The name the Ask card would show for this call. */
  function cardFor(registrationId: string, context: CapabilityInvocationContext) {
    const capability = wakesDomain.capabilities.find((cap) => cap.id === 'wakes.cancel')!;
    const deps: CapabilityDeps = { logger: noopLogger, wakeReads: () => reads };
    return capability.describeApprovalSubject!(deps, { registrationId }, context);
  }

  it('names the watch by its label, with its id, for the chat that owns it and for a person', async () => {
    const mine = watch(MINE);
    const named = { label: 'PR #123 in acme/site', id: mine.id };
    expect(await cardFor(mine.id, agentIn(MINE))).toEqual(named);
    expect(await cardFor(mine.id, {})).toEqual(named);
  });

  it('names nothing for an agent asking about another chat’s watch, or one that does not exist', async () => {
    const other = watch(OTHER);
    expect(await cardFor(other.id, agentIn(MINE))).toBeUndefined();
    expect(await cardFor('no-such', agentIn(MINE))).toBeUndefined();
  });
});

describe('the chat view and the announcer', () => {
  it('announces each changed chat once per tick, after the write', async () => {
    const mine = watch(MINE);
    watch(MINE, 'Another');
    expect(emitted).toEqual([]);
    await Promise.resolve();
    expect(emitted).toEqual([MINE]);
    wakes.end(mine.id, 'cancelled', 'app', APP);
    await Promise.resolve();
    expect(emitted).toEqual([MINE, MINE]);
  });

  it('lists a fire as waiting until its run starts, and names its app by its own nonce only', async () => {
    const mine = watch(MINE);
    const answer = await wakes.fire({
      registrationId: mine.id,
      extensionId: APP,
      appName: 'Demo Watcher',
      eventId: 'pr-123:merged',
      text: 'PR #123 in acme/site was merged by demo-user.',
    });
    const fire = wakes.fireById(answer.fireId)!;
    expect(chatWakesOf(db, MINE, reads.wakeView).pending).toEqual([
      { fireId: fire.id, runId: null, appName: 'Demo Watcher' },
    ]);

    const nonces = watcherWakeFenceNonces(fire.content);
    expect(nonces).toEqual([fire.fenceNonce]);
    expect(wakeAppsByNonce(db, [MINE], nonces).get(fire.fenceNonce)).toBe(APP);
    // The same fence typed into another chat matches nothing there.
    expect(wakeAppsByNonce(db, [OTHER], nonces).size).toBe(0);

    // Once its run is not waiting any more, it no longer counts.
    wakes.recordFireRun(fire.id, 'run-demo-1');
    expect(chatWakesOf(db, MINE, reads.wakeView).pending).toEqual([]);
  });

  it('says when a watch’s app is off', async () => {
    const deps = wakeViewDeps(
      { get: () => undefined },
      () => now,
      () => ({
        name: 'Demo Watcher',
        on: false,
      })
    );
    watch(MINE);
    expect(chatWakesOf(db, MINE, deps).watching[0]).toMatchObject({ appOn: false });
  });

  it('keeps an emit failure from reaching the write', async () => {
    const warn = vi.fn();
    const failing = new AnnouncingWakeStore(db, {
      now: () => now,
      view: () => {
        warn();
        throw new Error('stream gone');
      },
      emit: (_chatKey, view) => view(),
    });
    expect(() =>
      failing.create({ sessionId: MINE, extensionId: APP, label: 'Quiet' })
    ).not.toThrow();
    await Promise.resolve();
    expect(warn).toHaveBeenCalledOnce();
  });
});
