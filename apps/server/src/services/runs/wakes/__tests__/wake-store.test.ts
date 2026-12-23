/**
 * The wake store (spec `one-wake-and-watchers` §4, O3): every legal move and
 * every illegal pair, the limits of §4.4 (P14's store half), the fire rate
 * count, and the CHECKs that hold the same rules in the table. Real SQLite.
 */
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import {
  eq,
  WAKE_END_CAUSES,
  WAKE_END_CAUSES_BY_STATE,
  WAKE_REGISTRATION_STATES,
  wakeFires,
  wakeRegistrations,
  type Db,
} from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import { EffectStore } from '../../effects/effect-store.js';
import {
  canMoveWake,
  WAKE_LIMITS,
  WakeStore,
  WakeStoreError,
  type NewWakeRegistration,
  type WakeAuditLine,
  type WakeEndCause,
  type WakeEndState,
  type WakeState,
} from '../wake-store.js';

const CHAT = 'chat-demo-1';
const APP = 'pr-watcher-demo';
const DAY = 24 * 60 * 60_000;

let db: Db;
let now: number;
let wakes: WakeStore;

const ask = (over: Partial<NewWakeRegistration> = {}): NewWakeRegistration => ({
  sessionId: CHAT,
  extensionId: APP,
  label: 'PR #123 in acme/site',
  ...over,
});

/** The code a call refuses with, or `undefined` when it does not. */
function refusal(fn: () => unknown): string | undefined {
  try {
    fn();
    return undefined;
  } catch (err) {
    if (err instanceof WakeStoreError) return err.code;
    throw err;
  }
}

/** A registration put straight into `state`, so any pair can be tried from it. */
function registrationIn(state: WakeState): string {
  const { id } = wakes.create(ask());
  if (state !== 'active') {
    const by = WAKE_END_CAUSES_BY_STATE[state][0];
    db.update(wakeRegistrations)
      .set({ state, endedBy: by, endedAt: new Date(now).toISOString() })
      .where(eq(wakeRegistrations.id, id))
      .run();
  }
  return id;
}

const count = () => db.select().from(wakeRegistrations).all().length;

beforeEach(() => {
  db = createTestDb();
  now = Date.parse('2026-12-08T12:00:00.000Z');
  // With its outbox: an end a chat is told of writes its notice there (§6.5).
  wakes = new WakeStore(db, { now: () => now, effects: new EffectStore(db, { now: () => now }) });
});

describe('the store’s words', () => {
  it('are the table’s, and each end state allows causes from the one list', () => {
    // Fails if the move table names a state or a cause the CHECKs do not hold.
    const ends = WAKE_REGISTRATION_STATES.filter((state) => state !== 'active');
    expect(Object.keys(WAKE_END_CAUSES_BY_STATE).sort()).toEqual([...ends].sort());
    expect(Object.values(WAKE_END_CAUSES_BY_STATE).flat().sort()).toEqual(
      [...WAKE_END_CAUSES].sort()
    );
  });
});

describe('create (move 1)', () => {
  it('saves an active registration with the defaults of §4.1', () => {
    // Fails without the default deadline, `once` or `asked_by`.
    const made = wakes.create(ask({ askedByAgentId: 'agent-demo' }));
    expect(made).toMatchObject({
      sessionId: CHAT,
      extensionId: APP,
      state: 'active',
      endedBy: null,
      once: false,
      askedBy: 'tool_call',
      askedByAgentId: 'agent-demo',
      fireCount: 0,
      lastFiredAt: null,
      notAfter: now + 7 * DAY,
      createdAt: new Date(now).toISOString(),
    });
    expect(wakes.get(made.id)).toEqual(made);
  });

  it('keeps what it watches only as a canonical entity reference', () => {
    // Fails if `watches` is stored as given, or a bad one is refused instead of dropped.
    const url = wakes.create(ask({ watches: 'https://github.com/acme/site/pull/123' }));
    expect(url.watchesRef).toBe('acme/site#123');
    expect(wakes.create(ask({ watches: 'just some words' })).watchesRef).toBeNull();
    expect(wakes.create(ask({ watches: `acme/${'x'.repeat(200)}#1` })).watchesRef).toBeNull();
    expect(wakes.create(ask()).watchesRef).toBeNull();
  });

  describe('limits (P14, store half)', () => {
    it('refuses the 21st active registration in one chat, every mini app together', () => {
      // Fails without the per-chat count.
      for (let i = 0; i < WAKE_LIMITS.activePerChat; i += 1) {
        wakes.create(ask({ extensionId: `app-${i % 3}` }));
      }
      expect(refusal(() => wakes.create(ask({ extensionId: 'app-other' })))).toBe('limit_reached');
      expect(count()).toBe(WAKE_LIMITS.activePerChat);
    });

    it('counts only active ones: an ended one frees its place', () => {
      // Fails if the limit counts ended registrations.
      const ids = Array.from({ length: WAKE_LIMITS.activePerChat }, () => wakes.create(ask()).id);
      wakes.end(ids[0]!, 'cancelled', 'agent');
      expect(wakes.create(ask()).state).toBe('active');
    });

    it('refuses the 501st active registration one mini app holds', () => {
      // Fails without the per-mini-app count.
      for (let i = 0; i < WAKE_LIMITS.activePerExtension; i += 1) {
        wakes.create(ask({ sessionId: `chat-${i}` }));
      }
      expect(refusal(() => wakes.create(ask({ sessionId: 'chat-fresh' })))).toBe('limit_reached');
      expect(count()).toBe(WAKE_LIMITS.activePerExtension);
    });

    it.each([
      ['81 characters', 'x'.repeat(81)],
      ['empty', ''],
      ['blank', '   '],
      ['two lines', 'PR #123\nin acme/site'],
      ['a line separator', 'PR #123\u2028in acme/site'],
      ['a direction override', 'PR #123 ‮etis/emca'],
    ])('refuses a label that is %s', (_name, label) => {
      // Fails without the label check.
      expect(refusal(() => wakes.create(ask({ label })))).toBe('invalid_input');
      expect(count()).toBe(0);
    });

    it('says why: a second line, or a hidden character', () => {
      // Fails if the two refusals share one message.
      expect(() => wakes.create(ask({ label: 'PR #123\nin acme/site' }))).toThrow(/one line/);
      expect(() => wakes.create(ask({ label: 'PR #123 ‮etis/emca' }))).toThrow(/hidden/);
    });

    it('refuses a tag character Unicode has not assigned', () => {
      // Fails if only \p{Cf} is checked: U+E0000 and U+E0010 are outside it.
      expect(refusal(() => wakes.create(ask({ label: 'PR #123\u{E0000}' })))).toBe('invalid_input');
      expect(refusal(() => wakes.create(ask({ label: 'PR #123\u{E0010}' })))).toBe('invalid_input');
    });

    it('takes a label of exactly 80 characters', () => {
      expect(wakes.create(ask({ label: 'x'.repeat(80) })).label).toHaveLength(80);
    });

    it.each([
      ['31 days out', 31 * DAY, /thirty days/],
      ['in the past', -60_000, /a minute/],
      ['30 seconds out', 30_000, /a minute/],
    ])('refuses a deadline %s, naming the limit', (_name, offset, words) => {
      // Fails without the deadline check.
      try {
        wakes.create(ask({ notAfter: now + offset }));
        expect.unreachable();
      } catch (err) {
        expect(err).toBeInstanceOf(WakeStoreError);
        expect((err as WakeStoreError).code).toBe('invalid_input');
        expect((err as WakeStoreError).message).toMatch(words);
      }
      expect(count()).toBe(0);
    });

    it('takes a deadline of exactly thirty days and one of exactly a minute', () => {
      expect(wakes.create(ask({ notAfter: now + 30 * DAY })).notAfter).toBe(now + 30 * DAY);
      expect(wakes.create(ask({ notAfter: now + 60_000 })).notAfter).toBe(now + 60_000);
    });
  });
});

describe('moves (§4.2)', () => {
  const legal: [WakeEndState, WakeEndCause][] = [
    ['fired', 'fire'],
    ['expired', 'deadline'],
    ['cancelled', 'agent'],
    ['cancelled', 'person'],
    ['cancelled', 'app'],
    ['ended', 'app_removed'],
    ['ended', 'chat_gone'],
  ];

  it.each(legal)('active → %s by %s is written, with when', (to, by) => {
    // Fails if a legal move is refused or does not record its cause and time.
    const { id } = wakes.create(ask());
    now += 5_000;
    const ended = wakes.end(id, to, by);
    expect(ended).toMatchObject({ state: to, endedBy: by, endedAt: new Date(now).toISOString() });
    expect(wakes.get(id)).toEqual(ended);
  });

  const states = WAKE_REGISTRATION_STATES;
  it.each(states.flatMap((from) => states.map((to) => [from, to] as const)))(
    '%s → %s is written only when §4.2 has it',
    (from, to) => {
      // Fails if an end state moves, or a move §4.2 lacks is written.
      const id = registrationIn(from);
      const before = wakes.get(id);
      const by: WakeEndCause = to === 'active' ? 'agent' : WAKE_END_CAUSES_BY_STATE[to][0];
      if (from === 'active' && to !== 'active') {
        expect(wakes.end(id, to, by).state).toBe(to);
        return;
      }
      const code = refusal(() => wakes.end(id, to as WakeEndState, by));
      expect(code).toBe(from === 'active' ? 'invalid_input' : 'ended');
      expect(wakes.get(id)).toEqual(before);
    }
  );

  it.each(
    (['fired', 'expired', 'cancelled', 'ended'] as const).flatMap((to) =>
      WAKE_END_CAUSES.filter((by) => !canMoveWake('active', to, by)).map((by) => [to, by] as const)
    )
  )('active → %s by %s is refused: not that state’s cause', (to, by) => {
    // Fails if the store writes a cause its end state does not allow.
    const { id } = wakes.create(ask());
    expect(refusal(() => wakes.end(id, to, by))).toBe('invalid_input');
    expect(wakes.get(id)?.state).toBe('active');
  });

  it('answers not_found for no such id, and for another mini app’s', () => {
    // Fails if a mini app can end, or tell apart, another's registration.
    const { id } = wakes.create(ask());
    expect(refusal(() => wakes.end('01NOSUCHREGISTRATION000000', 'cancelled', 'app'))).toBe(
      'not_found'
    );
    expect(refusal(() => wakes.end(id, 'cancelled', 'app', 'another-app'))).toBe('not_found');
    expect(wakes.get(id, 'another-app')).toBeUndefined();
    expect(wakes.get(id)?.state).toBe('active');
  });

  it('the table refuses an end with no cause, or the wrong one, written around the store', () => {
    // Fails without the `wake_registrations_end` CHECK.
    const { id } = wakes.create(ask());
    const write = (set: Record<string, unknown>) => () =>
      db.update(wakeRegistrations).set(set).where(eq(wakeRegistrations.id, id)).run();
    expect(write({ state: 'fired' })).toThrow(/CHECK/);
    expect(write({ state: 'fired', endedBy: 'person', endedAt: 'x' })).toThrow(/CHECK/);
    expect(write({ endedBy: 'agent' })).toThrow(/CHECK/);
  });
});

describe('list and get', () => {
  it('narrows by mini app, by chat and by state, newest first', () => {
    // Fails if a filter is ignored or the order is not newest first.
    const first = wakes.create(ask());
    now += 1_000;
    const second = wakes.create(ask());
    now += 1_000;
    const elsewhere = wakes.create(ask({ sessionId: 'chat-demo-2', extensionId: 'other-app' }));
    wakes.end(first.id, 'cancelled', 'person');

    const ids = (list: { id: string }[]) => list.map((r) => r.id);
    expect(ids(wakes.list())).toEqual([elsewhere.id, second.id, first.id]);
    expect(ids(wakes.list({ extensionId: APP }))).toEqual([second.id, first.id]);
    expect(ids(wakes.list({ sessionId: 'chat-demo-2' }))).toEqual([elsewhere.id]);
    expect(ids(wakes.list({ extensionId: APP, states: ['active'] }))).toEqual([second.id]);
    expect(ids(wakes.list({ states: ['cancelled', 'ended'] }))).toEqual([first.id]);
    expect(wakes.list({ states: [] })).toEqual([]);
    expect(ids(wakes.list({}, 1))).toEqual([elsewhere.id]);
  });
});

describe('the fire rate (§4.4)', () => {
  /** A fire row, written as O7's `fire` will write it. */
  function fireAt(registrationId: string, eventId: string, at: number): void {
    db.insert(wakeFires)
      .values({
        id: `fire-${eventId}`,
        registrationId,
        eventId,
        content: 'fenced words',
        fenceNonce: 'nonce-demo',
        firedAt: new Date(at).toISOString(),
      })
      .run();
  }

  it('counts the fires of the last rolling hour, for that registration only', () => {
    // Fails if the count ignores the window or the registration.
    const { id } = wakes.create(ask());
    const other = wakes.create(ask());
    fireAt(id, 'old', now - 61 * 60_000);
    for (let i = 0; i < WAKE_LIMITS.firesPerHour - 1; i += 1) fireAt(id, `e${i}`, now - i * 60_000);
    fireAt(other.id, 'theirs', now);
    expect(wakes.firesInLastHour(id)).toBe(WAKE_LIMITS.firesPerHour - 1);
    expect(wakes.fireRateReached(id)).toBe(false);
    fireAt(id, 'thirtieth', now);
    expect(wakes.fireRateReached(id)).toBe(true);
    now += 61 * 60_000;
    expect(wakes.fireRateReached(id)).toBe(false);
  });

  it('the table keeps one fire per event of a registration', () => {
    // Fails without `wake_fires_event_unique` (K2).
    const { id } = wakes.create(ask());
    fireAt(id, 'merged', now);
    expect(() =>
      db
        .insert(wakeFires)
        .values({
          id: 'fire-again',
          registrationId: id,
          eventId: 'merged',
          content: 'x',
          fenceNonce: 'n',
          firedAt: new Date(now).toISOString(),
        })
        .run()
    ).toThrow(/UNIQUE/);
  });

  it('the table holds a fire kept for a beat, and refuses an outcome it does not know', () => {
    // Fails without `kept` in `wake_fires_outcome`, or with that CHECK gone (O13).
    const { id } = wakes.create(ask());
    fireAt(id, 'merged', now);
    const write = (set: Record<string, unknown>) => () =>
      db.update(wakeFires).set(set).where(eq(wakeFires.id, 'fire-merged')).run();
    expect(write({ outcome: 'kept' })).not.toThrow();
    expect(write({ outcome: 'read' })).toThrow(/CHECK/);
    expect(write({ outcome: 'kept', runId: 'run-demo' })).toThrow(/CHECK/);
  });
});

describe('a watch that ends because its chat is gone (§4.5)', () => {
  let recorded: Mock<(line: WakeAuditLine) => void>;

  beforeEach(() => {
    recorded = vi.fn<(line: WakeAuditLine) => void>();
    wakes = new WakeStore(db, {
      now: () => now,
      effects: new EffectStore(db, { now: () => now }),
      audit: recorded,
    });
  });

  it.each([
    ['its chat is gone', (id: string) => wakes.endForGoneChat(wakes.get(id)!.sessionId)],
    ['its chat cannot be woken', (id: string) => wakes.endForUnreachableChat(id)],
  ])('tells nobody, and the audit trail records it, when %s', (_why, endIt) => {
    // Fails if a `chat_gone` end is only logged.
    const { id } = wakes.create(ask());
    endIt(id);
    expect(wakes.get(id)).toMatchObject({ state: 'ended', endedBy: 'chat_gone' });
    expect(recorded).toHaveBeenCalledTimes(1);
    expect(recorded.mock.calls[0]![0]).toMatchObject({
      action: 'wake.watch_ended',
      target: { type: 'wake_registration', id },
    });
    expect(db.select().from(wakeFires).all()).toEqual([]);
    // Already ended: nothing more is recorded.
    endIt(id);
    expect(recorded).toHaveBeenCalledTimes(1);
  });
});
