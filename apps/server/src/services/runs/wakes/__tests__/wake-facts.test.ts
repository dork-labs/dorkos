/**
 * A chat's registrations follow the chat (spec `one-wake-and-watchers` §6.7;
 * the store halves of P12 and P13): re-keyed, carried to another account, or
 * gone. Each fact goes the real way: the computer side's reporter (the queue
 * store's re-key and reap, the carry-over's report) through the registered
 * facts sink to the wake store. Real SQLite.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq, turnRuns, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import { MessageQueueStore } from '../../../session/message-queue-store.js';
import { reportChatCarried } from '../../../session/turn-port/chat-carried.js';
import { setTurnFactsSink } from '../../../session/turn-port/index.js';
import { linkingFactsSink } from '../../run-bindings.js';
import { createRunFactsSink } from '../../run-facts-sink.js';
import { RunStore } from '../../run-store.js';
import { withWakeFacts } from '../wake-facts.js';
import { WakeStore } from '../wake-store.js';

const OLD = 'chat-demo-old';
const NEW = 'chat-demo-new';
const EPOCH = '01BOOTEPOCH000000000000000';

let db: Db;
let now: number;
let runs: RunStore;
let wakes: WakeStore;
let queue: MessageQueueStore;

const register = (sessionId: string, label = 'PR #7 in acme/site') =>
  wakes.create({ sessionId, extensionId: 'pr-watcher-demo', label });

/** A live run of the chat, so a re-key of two live chats is refused by the run record. */
function liveRun(chatKey: string): string {
  const run = runs.create({ chatKey, status: 'queued', openedBy: 'caller', origin: null });
  db.update(turnRuns)
    .set({ status: 'running', ownerEpoch: EPOCH, leaseUntil: now + 60_000 })
    .where(eq(turnRuns.id, run.id))
    .run();
  return run.id;
}

beforeEach(() => {
  db = createTestDb();
  now = Date.parse('2026-12-08T12:00:00.000Z');
  runs = new RunStore(db, { epoch: EPOCH, now: () => now });
  wakes = new WakeStore(db, { now: () => now });
  queue = new MessageQueueStore(db);
  setTurnFactsSink(linkingFactsSink(db, runs));
});

afterEach(() => setTurnFactsSink(undefined));

describe('a re-keyed chat (P13, store half)', () => {
  it('moves its registrations, ended ones too, with its runs', () => {
    // Fails if the re-key fact does not reach the wake store.
    const active = register(OLD);
    const ended = register(OLD);
    wakes.end(ended.id, 'cancelled', 'person');
    const other = register('chat-demo-other');
    const run = runs.create({ chatKey: OLD, status: 'queued', openedBy: 'caller', origin: null });

    queue.rekeySession(OLD, NEW);

    expect(wakes.get(active.id)?.sessionId).toBe(NEW);
    expect(wakes.get(ended.id)?.sessionId).toBe(NEW);
    expect(wakes.get(other.id)?.sessionId).toBe('chat-demo-other');
    expect(runs.get(run.id)?.sessionId).toBe(NEW);
  });

  it('moves them in the re-key’s own transaction: a re-key that rolls back moves none', () => {
    // Fails if the registrations are moved outside the queue store's transaction.
    const active = register(OLD);
    expect(() =>
      db.transaction((tx) => {
        queue.rekeySession(OLD, NEW, tx);
        throw new Error('the re-key failed after the facts');
      })
    ).toThrow('the re-key failed');
    expect(wakes.get(active.id)?.sessionId).toBe(OLD);
  });

  it('a wake store that fails stops nothing: the runs still re-key, the carry and reap still run', () => {
    // Fails if a wake store error escapes `withWakeFacts` and skips the run record's handling.
    class BrokenWakes extends WakeStore {
      override rekeyChat(): number {
        throw new Error('the wake store is broken');
      }
      override carryChat(): number {
        throw new Error('the wake store is broken');
      }
      override endForGoneChat(): number {
        throw new Error('the wake store is broken');
      }
    }
    const base = linkingFactsSink(db, runs);
    const dispatcher = withWakeFacts(createRunFactsSink(runs).dispatcher, new BrokenWakes(db));
    setTurnFactsSink({ ...base, dispatcher });
    const run = runs.create({ chatKey: OLD, status: 'queued', openedBy: 'caller', origin: null });

    queue.rekeySession(OLD, NEW);
    expect(runs.get(run.id)?.sessionId).toBe(NEW);
    expect(() => dispatcher.chatCarried(NEW, OLD)).not.toThrow();
    expect(() => dispatcher.chatGone(NEW)).not.toThrow();
  });

  it('moves them even when the run record refuses, as the queue rows still move', () => {
    // Fails if the registrations move only when the runs could.
    const active = register(OLD);
    const oldRun = liveRun(OLD);
    liveRun(NEW);
    queue.rekeySession(OLD, NEW);
    expect(wakes.get(active.id)?.sessionId).toBe(NEW);
    expect(runs.get(oldRun)?.sessionId).toBe(OLD);
  });
});

describe('a chat carried to another account (P12, store half)', () => {
  it('moves its active registrations to the new chat; ended ones stay', () => {
    // Fails if `chatCarried` is not reported, or moves ended registrations.
    const active = register(OLD);
    const fired = register(OLD);
    wakes.end(fired.id, 'fired', 'fire');
    const other = register('chat-demo-other');

    reportChatCarried(OLD, NEW);

    expect(wakes.get(active.id)?.sessionId).toBe(NEW);
    expect(wakes.get(fired.id)?.sessionId).toBe(OLD);
    expect(wakes.get(other.id)?.sessionId).toBe('chat-demo-other');
    expect(wakes.list({ sessionId: NEW, states: ['active'] }).map((r) => r.id)).toEqual([
      active.id,
    ]);
  });

  it('leaves the old chat’s queued words where they are', () => {
    // Fails if the carry moves the old chat's queue (§6.7 item 4).
    register(OLD);
    const row = queue.enqueue({ sessionId: OLD, content: 'a queued wake', clientId: 'client-a' });
    reportChatCarried(OLD, NEW);
    expect(queue.list(OLD).map((queued) => queued.id)).toEqual([row.id]);
    expect(queue.list(NEW)).toEqual([]);
  });

  it('with no run record wired, reports nothing and throws nothing', () => {
    // Fails if the carry-over could reject after its new chat started.
    setTurnFactsSink(undefined);
    const active = register(OLD);
    expect(() => reportChatCarried(OLD, NEW)).not.toThrow();
    expect(wakes.get(active.id)?.sessionId).toBe(OLD);
  });
});

describe('a chat that is gone (P13, store half)', () => {
  it('ends its active registrations chat_gone when its queue is reaped, telling nobody', () => {
    // Fails if the reap does not report `chatGone`, or ends another chat's.
    const active = register(OLD);
    const cancelled = register(OLD);
    wakes.end(cancelled.id, 'cancelled', 'agent');
    const other = register('chat-demo-other');
    queue.enqueue({ sessionId: OLD, content: 'never ran', clientId: 'client-a' });
    now += 1_000;

    queue.deleteForSessions([OLD]);

    // The reap's own store runs on the real clock, so only the end's shape is checked here.
    expect(wakes.get(active.id)).toMatchObject({ state: 'ended', endedBy: 'chat_gone' });
    expect(Date.parse(wakes.get(active.id)?.endedAt ?? '')).not.toBeNaN();
    expect(wakes.get(cancelled.id)).toMatchObject({ state: 'cancelled', endedBy: 'agent' });
    expect(wakes.get(other.id)?.state).toBe('active');
  });

  it('one chat whose fact fails stops neither the reap nor the other chat', () => {
    // Fails if the chunk's chats are reported as one call, so one throw skips the rest.
    const base = linkingFactsSink(db, runs);
    setTurnFactsSink({
      ...base,
      dispatcher: {
        ...base.dispatcher,
        chatGone: (chatKey) => {
          if (chatKey === OLD) throw new Error('the space side refused');
          base.dispatcher.chatGone(chatKey);
        },
      },
    });
    const refused = register(OLD);
    const other = register(NEW);
    queue.enqueue({ sessionId: OLD, content: 'never ran', clientId: 'client-a' });
    queue.enqueue({ sessionId: NEW, content: 'never ran either', clientId: 'client-a' });

    queue.deleteForSessions([OLD, NEW]);

    expect(queue.list(OLD)).toEqual([]);
    expect(queue.list(NEW)).toEqual([]);
    expect(wakes.get(other.id)?.endedBy).toBe('chat_gone');
    expect(wakes.get(refused.id)?.state).toBe('active');
  });

  it('ends them for a gone chat that had no queued rows too', () => {
    // Fails if `chatGone` is reported only for chats that held rows.
    const active = register(OLD);
    queue.deleteForSessions([OLD]);
    expect(wakes.get(active.id)?.endedBy).toBe('chat_gone');
  });
});
