/**
 * A watcher's fire (spec `one-wake-and-watchers` §5.1, §5.2; O7b): every
 * answer, the one transaction it saves (the fire, its `wake_chat` effect with
 * references only, the count and move 2), the chat's lock around it, and a
 * waiting wake following its chat on a re-key or a carry (§6.7). Real SQLite.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { eq, turnEffects, wakeFires, wakeRegistrations, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import { EffectStore } from '../../effects/effect-store.js';
import { WakeStore, WakeStoreError, type WakeFireInput } from '../wake-store.js';
import { WATCHER_WAKE_NOT_AFTER_MS } from '../wake-fire.js';
import { ENDED_EVENT_ID, isWatchDeadlineKey } from '../wake-ended.js';

const CHAT = 'chat-demo-1';
const APP = 'pr-watcher-demo';
const HOUR = 60 * 60_000;

let db: Db;
let now: number;
let effects: EffectStore;
let locked: string[];
let wakes: WakeStore;

beforeEach(() => {
  db = createTestDb();
  now = Date.parse('2026-12-01T09:00:00.000Z');
  effects = new EffectStore(db, { now: () => now });
  locked = [];
  wakes = new WakeStore(db, {
    now: () => now,
    effects,
    chatLock: async (chatKey, fn) => {
      locked.push(chatKey);
      return fn();
    },
  });
});

const register = (over: { once?: boolean; sessionId?: string } = {}) =>
  wakes.create({ sessionId: CHAT, extensionId: APP, label: 'PR #123 in acme/site', ...over });

const fire = (registrationId: string, over: Partial<WakeFireInput> = {}) =>
  wakes.fire({
    registrationId,
    extensionId: APP,
    appName: 'PR Watcher',
    eventId: 'pr-123:merged',
    text: 'PR #123 in acme/site was merged by demo-user.',
    ...over,
  });

/** The code a fire refuses with, or `undefined`. */
async function refusal(call: Promise<unknown>): Promise<string | undefined> {
  try {
    await call;
    return undefined;
  } catch (err) {
    if (err instanceof WakeStoreError) return err.code;
    throw err;
  }
}

// The mini app's own fires and wakes: not the core's deadline or ended notice (`wake-ended.ts`).
const fires = () =>
  db
    .select()
    .from(wakeFires)
    .all()
    .filter((row) => !row.eventId.startsWith('dorkos.'));
const wakeEffects = () =>
  db
    .select()
    .from(turnEffects)
    .where(eq(turnEffects.kind, 'wake_chat'))
    .all()
    .filter((row) => !isWatchDeadlineKey(row.key) && !row.key.endsWith(`/${ENDED_EVENT_ID}`));

describe('fire (§5.1, §5.2)', () => {
  it('saves the fire, its wake with references only, and the count, under the chat’s lock', async () => {
    const { id } = register();
    const answer = await fire(id);

    expect(answer.status).toBe('saved');
    expect(locked).toEqual([CHAT]);
    const [row] = fires();
    expect(row).toMatchObject({ id: answer.fireId, registrationId: id, eventId: 'pr-123:merged' });
    // The words are fenced once, with everything the app wrote inside the fence.
    const begin = row!.content.indexOf(`--- BEGIN UNTRUSTED WATCHER WAKE ${row!.fenceNonce} ---`);
    const end = row!.content.indexOf(`--- END UNTRUSTED WATCHER WAKE ${row!.fenceNonce} ---`);
    expect(begin).toBeGreaterThan(0);
    const inside = row!.content.slice(begin, end);
    for (const own of [
      'PR Watcher',
      'Watching: PR #123 in acme/site',
      'Event: pr-123:merged',
      'demo-user',
    ]) {
      expect(inside).toContain(own);
    }
    expect(row!.content.slice(0, begin)).not.toContain('PR Watcher');

    const [effect] = wakeEffects();
    expect(effect).toMatchObject({
      key: `wake:watcher:${id}/pr-123:merged`,
      sessionId: CHAT,
      runId: null,
      delivery: 'repeatable',
      state: 'pending',
      notAfter: now + WATCHER_WAKE_NOT_AFTER_MS,
    });
    expect(JSON.parse(effect!.payloadJson)).toEqual({ source: 'watcher', fireId: answer.fireId });
    expect(wakes.get(id)).toMatchObject({ state: 'active', fireCount: 1, lastFiredAt: now });
  });

  it('answers a repeat with the first fire, whatever the registration’s state now (P2, P10)', async () => {
    const { id } = register();
    const first = await fire(id);
    now += HOUR;
    expect(await fire(id, { text: 'other words' })).toEqual({
      status: 'repeat',
      fireId: first.fireId,
    });
    wakes.end(id, 'cancelled', 'person');
    expect(await fire(id)).toEqual({ status: 'repeat', fireId: first.fireId });

    expect(fires()).toHaveLength(1);
    expect(wakeEffects()).toHaveLength(1);
    expect(wakes.get(id)?.fireCount).toBe(1);
  });

  it('refuses a new event once the registration ended or passed its deadline (P10)', async () => {
    const cancelled = register();
    wakes.end(cancelled.id, 'cancelled', 'app');
    expect(await refusal(fire(cancelled.id))).toBe('ended');

    const late = register();
    now = late.notAfter;
    expect(await refusal(fire(late.id))).toBe('ended');

    expect(fires()).toEqual([]);
    expect(wakeEffects()).toEqual([]);
  });

  it('ends a watch it finds past its deadline, with one notice, though the sweep has not run', async () => {
    // Fails if a late fire only refuses: the deadline must hold without its own effect.
    const late = register();
    const earlier = await fire(late.id, { eventId: 'before' });
    now = late.notAfter + 1;
    expect(await refusal(fire(late.id))).toBe('ended');
    expect(wakes.get(late.id)).toMatchObject({ state: 'expired', endedBy: 'deadline' });
    expect(await refusal(fire(late.id, { eventId: 'again' }))).toBe('ended');
    const notices = db.select().from(wakeFires).where(eq(wakeFires.eventId, 'dorkos.ended')).all();
    expect(notices).toHaveLength(1);
    // A repeat is answered as one, whatever the state now (§5.2 step 2).
    expect(await fire(late.id, { eventId: 'before' })).toEqual({
      status: 'repeat',
      fireId: earlier.fireId,
    });
  });

  it('answers not_found alike for another mini app’s registration and for none', async () => {
    const { id } = register();
    const other = await fire(id, { extensionId: 'another-app' }).catch((err: Error) => err.message);
    const none = await fire('01NOSUCHREGISTRATION000000').catch((err: Error) => err.message);
    expect(other).toBe(none);
    expect(await refusal(fire(id, { extensionId: 'another-app' }))).toBe('not_found');
    expect(fires()).toEqual([]);
  });

  it.each([
    ['a core id', { eventId: 'dorkos.ended' }],
    ['a space in the id', { eventId: 'pr 123' }],
    ['an id past 128 characters', { eventId: 'a'.repeat(129) }],
    ['no words', { text: '   ' }],
    ['words past 20,000 characters', { text: 'a'.repeat(20_001) }],
  ])('refuses %s as invalid_input and saves nothing', async (_name, over) => {
    const { id } = register();
    expect(await refusal(fire(id, over))).toBe('invalid_input');
    expect(fires()).toEqual([]);
    expect(wakeEffects()).toEqual([]);
  });

  it('takes the longest event id into its key', async () => {
    const { id } = register();
    const eventId = 'e'.repeat(128);
    expect((await fire(id, { eventId })).status).toBe('saved');
    expect(wakeEffects()[0]?.key).toBe(`wake:watcher:${id}/${eventId}`);
  });

  it('refuses the 31st fire in an hour as rate_limited, and saves it once the hour has passed', async () => {
    const { id } = register();
    for (let i = 0; i < 30; i++) await fire(id, { eventId: `event-${i}` });
    expect(await refusal(fire(id, { eventId: 'event-30' }))).toBe('rate_limited');
    expect(fires()).toHaveLength(30);
    now += HOUR + 1;
    expect((await fire(id, { eventId: 'event-30' })).status).toBe('saved');
  });

  it('ends a once registration, and any registration on a final fire (move 2)', async () => {
    const once = register({ once: true });
    await fire(once.id);
    expect(wakes.get(once.id)).toMatchObject({ state: 'fired', endedBy: 'fire' });
    expect(await refusal(fire(once.id, { eventId: 'later' }))).toBe('ended');

    const open = register();
    await fire(open.id, { eventId: 'one' });
    await fire(open.id, { eventId: 'two', final: true });
    expect(wakes.get(open.id)).toMatchObject({ state: 'fired', fireCount: 2 });
  });
});

describe('a waiting wake follows its chat (§6.7; P12, P13 store halves)', () => {
  it('fires under the chat it moved to while the fire waited for the lock', async () => {
    const { id } = register();
    let carry = true;
    wakes = new WakeStore(db, {
      now: () => now,
      effects,
      chatLock: async (chatKey, fn) => {
        locked.push(chatKey);
        if (carry) {
          carry = false;
          wakes.carryChat(CHAT, 'chat-demo-2');
        }
        return fn();
      },
    });
    expect((await fire(id)).status).toBe('saved');
    expect(locked).toEqual([CHAT, 'chat-demo-2']);
    expect(wakeEffects()[0]?.sessionId).toBe('chat-demo-2');
  });

  it('refuses as rate_limited, saving nothing, when it moves twice while the fire waits', async () => {
    const { id } = register();
    const hops = ['chat-demo-2', 'chat-demo-3'];
    wakes = new WakeStore(db, {
      now: () => now,
      effects,
      chatLock: async (chatKey, fn) => {
        const to = hops.shift();
        if (to) wakes.carryChat(chatKey, to);
        return fn();
      },
    });
    expect(await refusal(fire(id))).toBe('rate_limited');
    expect(fires()).toEqual([]);
  });

  it('answers ended, saving nothing, when the watch ends while the fire waits for the lock', async () => {
    // Fails if the fire does not read the watch again inside its own transaction.
    const { id } = register();
    wakes = new WakeStore(db, {
      now: () => now,
      effects,
      chatLock: async (_chatKey, fn) => {
        wakes.end(id, 'cancelled', 'agent');
        return fn();
      },
    });
    expect(await refusal(fire(id))).toBe('ended');
    expect(fires()).toEqual([]);
    expect(wakeEffects()).toEqual([]);
  });

  it('moves on a re-key, with every registration', async () => {
    const { id } = register();
    await fire(id);
    wakes.rekeyChat(CHAT, 'chat-demo-1-new');
    expect(wakeEffects()[0]?.sessionId).toBe('chat-demo-1-new');
    expect(wakes.get(id)?.sessionId).toBe('chat-demo-1-new');
  });

  it('moves on a carry only for the active registrations it carries', async () => {
    const active = register();
    const ended = register({ once: true });
    await fire(active.id, { eventId: 'a' });
    await fire(ended.id, { eventId: 'b' });
    wakes.carryChat(CHAT, 'chat-demo-2');

    const byKey = new Map(wakeEffects().map((row) => [row.key, row.sessionId]));
    expect(byKey.get(`wake:watcher:${active.id}/a`)).toBe('chat-demo-2');
    expect(byKey.get(`wake:watcher:${ended.id}/b`)).toBe(CHAT);
    expect(
      db.select().from(wakeRegistrations).where(eq(wakeRegistrations.id, ended.id)).get()?.sessionId
    ).toBe(CHAT);
  });
});
