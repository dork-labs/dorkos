/**
 * The wake store: the only code that reads or writes `wake_registrations`
 * and `wake_fires` (spec `one-wake-and-watchers` §4.3, DOR-3563).
 *
 * It makes a registration within the limits of §4.4 (move 1), ends one by
 * the guarded moves of §4.2 (an end state never moves; every other pair is
 * refused), lists and reads them, counts a registration's fires for the fire
 * rate, and follows a chat that is re-keyed, carried to another account or
 * gone (§6.7). It answers in its own types (`wake-types.ts`), never Drizzle
 * rows, and refuses with a {@link WakeStoreError} that writes nothing.
 *
 * Every write is one synchronous `better-sqlite3` transaction: `immediate`
 * on its own, a savepoint inside one already open on the connection (the
 * queue store's, or the run store's for a re-key), so a registration moves in
 * the same transaction as the fact that moved it.
 *
 * It fires a wake (`fire`, §5.2) under the chat's lock, and answers and
 * records what delivery needs of a fire (§5.3). The deadline sweep and the
 * ended notice (§6.5) are a later step's; they write through this store too.
 *
 * @module services/runs/wakes/wake-store
 */
import { monotonicFactory } from 'ulidx';
import {
  and,
  count,
  desc,
  eq,
  gt,
  inArray,
  isNull,
  lt,
  wakeFires,
  wakeRegistrations,
  type Db,
  type SQL,
} from '@dorkos/db';
import { formatEntityRef, parseEntityRef } from '@dorkos/shared/entity-ref';
import { CONTROL_CHARACTER, INVISIBLE_CHARACTER } from '@dorkos/shared/untrusted-text';
import { logger } from '../../../lib/logger.js';
import {
  checkedEventId,
  fireInTransaction,
  toWakeFire,
  WATCHER_WAKE_KEY_PREFIX,
  watcherWakeKey,
  type WakeFire,
  type WakeFireAnswer,
  type WakeFireInput,
  type WakeOutbox,
} from './wake-fire.js';
import {
  canMoveWake,
  FIRE_RATE_WINDOW_MS,
  toWakeRegistration,
  WAKE_LIMITS,
  WakeStoreError,
  type NewWakeRegistration,
  type WakeEndCause,
  type WakeEndState,
  type WakeListFilter,
  type WakeRegistration,
} from './wake-types.js';

export * from './wake-types.js';
export type { WakeFire, WakeFireAnswer, WakeFireInput } from './wake-fire.js';

const nextWakeId = monotonicFactory();

/**
 * Run `fn` holding a chat's lock: every write to `turn_effects` for one chat
 * is made inside it (step 5 §5). The run record hands in `withDispatchMutex`.
 */
export type ChatLock = <T>(chatKey: string, fn: () => T) => Promise<T>;

/** Options for {@link WakeStore}. */
export interface WakeStoreOptions {
  /** The clock, epoch ms. Injected by tests. */
  now?: () => number;
  /**
   * The outbox: where a fire saves its `wake_chat` effect, and where a moved
   * chat's waiting wakes follow it (§6.7). Without it `fire` refuses.
   */
  effects?: WakeOutbox;
  /** The chat's lock, taken around a fire's transaction (§5.2). */
  chatLock?: ChatLock;
}

/** The lock when none is handed in: the transaction alone. */
const NO_LOCK: ChatLock = (_chatKey, fn) => Promise.resolve(fn());

/** The registrations over the machine store's `wake_registrations` and `wake_fires` tables. */
export class WakeStore {
  private readonly now: () => number;
  private readonly effects: WakeStoreOptions['effects'];
  private readonly chatLock: ChatLock;
  // One factory for every instance, so ids made in the same millisecond still sort in save order.
  private readonly nextId = nextWakeId;

  /**
   * Open the store over the machine store.
   *
   * @param db - The machine store.
   * @param opts - In tests, the clock.
   */
  constructor(
    private readonly db: Db,
    opts: WakeStoreOptions = {}
  ) {
    this.now = opts.now ?? Date.now;
    this.effects = opts.effects;
    this.chatLock = opts.chatLock ?? NO_LOCK;
  }

  /**
   * Run `fn` as one immediate transaction, or inside the one already open.
   *
   * @param fn - The reads and writes.
   */
  transaction<T>(fn: () => T): T {
    return this.db.transaction(() => fn(), { behavior: 'immediate' });
  }

  /**
   * Make a registration (move 1 of §4.2), `active`, within the limits of §4.4.
   * Nothing is saved when it is refused.
   *
   * @param input - The registration. Its chat comes from the tool call, never a mini app.
   * @returns The saved registration.
   * @throws {WakeStoreError} `invalid_input` for a label, a deadline or an id that breaks §4.4;
   *   `limit_reached` when the chat or the mini app holds as many active ones as it may.
   */
  create(input: NewWakeRegistration): WakeRegistration {
    const now = this.now();
    if (input.sessionId.length === 0 || input.extensionId.length === 0) {
      throw new WakeStoreError('invalid_input', 'A registration needs a chat and a mini app.');
    }
    const label = checkedLabel(input.label);
    const notAfter = checkedDeadline(input.notAfter, now);
    return this.transaction(() => {
      if (
        this.activeCount(eq(wakeRegistrations.sessionId, input.sessionId)) >=
        WAKE_LIMITS.activePerChat
      ) {
        throw new WakeStoreError(
          'limit_reached',
          `This chat is already waiting on ${WAKE_LIMITS.activePerChat} things. Stop one first.`
        );
      }
      if (
        this.activeCount(eq(wakeRegistrations.extensionId, input.extensionId)) >=
        WAKE_LIMITS.activePerExtension
      ) {
        throw new WakeStoreError(
          'limit_reached',
          `This mini app already holds ${WAKE_LIMITS.activePerExtension} active watches. Stop one first.`
        );
      }
      const id = this.nextId(now);
      this.db
        .insert(wakeRegistrations)
        .values({
          id,
          sessionId: input.sessionId,
          extensionId: input.extensionId,
          label,
          watchesRef: watchesRefOf(input.watches),
          notAfter,
          once: input.once ?? false,
          askedByAgentId: input.askedByAgentId ?? null,
          askedByRunId: input.askedByRunId ?? null,
          askedByBackgroundWorkId: input.askedByBackgroundWorkId ?? null,
          askedBy: input.askedBy ?? 'tool_call',
          state: 'active',
          createdAt: new Date(now).toISOString(),
        })
        .run();
      return this.get(id)!;
    });
  }

  /**
   * One registration, or `undefined`. With `extensionId`, only one that mini
   * app holds: another's answers the same as one that does not exist (§5.1).
   *
   * @param id - The registration.
   * @param extensionId - The mini app that must hold it, when one asks.
   */
  get(id: string, extensionId?: string): WakeRegistration | undefined {
    const row = this.db
      .select()
      .from(wakeRegistrations)
      .where(
        extensionId === undefined
          ? eq(wakeRegistrations.id, id)
          : and(eq(wakeRegistrations.id, id), eq(wakeRegistrations.extensionId, extensionId))
      )
      .get();
    return row ? toWakeRegistration(row) : undefined;
  }

  /**
   * Registrations, newest first, narrowed by mini app, by chat and by state.
   *
   * @param filter - Which ones. An empty filter reads every one.
   * @param limit - At most this many, when given.
   */
  list(filter: WakeListFilter = {}, limit?: number): WakeRegistration[] {
    const where: SQL[] = [];
    if (filter.extensionId !== undefined) {
      where.push(eq(wakeRegistrations.extensionId, filter.extensionId));
    }
    if (filter.sessionId !== undefined) {
      where.push(eq(wakeRegistrations.sessionId, filter.sessionId));
    }
    if (filter.states !== undefined) {
      if (filter.states.length === 0) return [];
      where.push(inArray(wakeRegistrations.state, [...filter.states]));
    }
    const query = this.db
      .select()
      .from(wakeRegistrations)
      .where(where.length > 0 ? and(...where) : undefined)
      .orderBy(desc(wakeRegistrations.id));
    return (limit === undefined ? query.all() : query.limit(limit).all()).map(toWakeRegistration);
  }

  /**
   * End a registration (moves 2 to 5 of §4.2): only out of `active`, and only
   * with a cause its end state allows. An end state never moves.
   *
   * @param id - The registration.
   * @param to - The end state.
   * @param by - What ended it.
   * @param extensionId - The mini app that must hold it, when a mini app asks.
   * @returns The registration, ended.
   * @throws {WakeStoreError} `not_found`; `ended` when it already ended; `invalid_input`
   *   for a move §4.2 does not have.
   */
  end(id: string, to: WakeEndState, by: WakeEndCause, extensionId?: string): WakeRegistration {
    return this.transaction(() => {
      const current = this.get(id, extensionId);
      if (!current) throw new WakeStoreError('not_found', 'No such registration.');
      if (current.state !== 'active') {
        throw new WakeStoreError(
          'ended',
          `This registration already ended: it is ${current.state}.`
        );
      }
      if (!canMoveWake(current.state, to, by)) {
        throw new WakeStoreError('invalid_input', `A registration cannot become ${to} by ${by}.`);
      }
      const endedAt = new Date(this.now()).toISOString();
      this.db
        .update(wakeRegistrations)
        .set({ state: to, endedBy: by, endedAt })
        .where(and(eq(wakeRegistrations.id, id), eq(wakeRegistrations.state, 'active')))
        .run();
      return { ...current, state: to, endedBy: by, endedAt };
    });
  }

  /**
   * How many fires a registration has had in the last rolling hour: what the
   * fire rate of §4.4 is checked against.
   *
   * @param registrationId - The registration.
   */
  firesInLastHour(registrationId: string): number {
    const since = new Date(this.now() - FIRE_RATE_WINDOW_MS).toISOString();
    return (
      this.db
        .select({ value: count() })
        .from(wakeFires)
        .where(and(eq(wakeFires.registrationId, registrationId), gt(wakeFires.firedAt, since)))
        .get()?.value ?? 0
    );
  }

  /**
   * Whether a registration has had all the fires it may in the last rolling
   * hour, so one more is refused `rate_limited` (§4.4). Ask it inside the fire's
   * own transaction, before the insert, or two fires at once can both pass.
   *
   * @param registrationId - The registration.
   */
  fireRateReached(registrationId: string): boolean {
    return this.firesInLastHour(registrationId) >= WAKE_LIMITS.firesPerHour;
  }

  /**
   * Fire a wake (§5.1, §5.2): one immediate transaction under the chat's lock
   * that saves the fire, its `wake_chat` effect (references only) and the
   * registration's count, and ends it for a `once` registration or a `final`
   * fire (move 2). The effect's insert wakes the worker. A fire with an event
   * id this registration already fired answers `repeat`, whatever its state now.
   *
   * @param input - The fire, from the mini app that holds the registration.
   * @returns `saved` or `repeat`, with the fire's id.
   * @throws {WakeStoreError} `not_found` for an id this mini app does not hold;
   *   `ended`; `rate_limited`; `invalid_input` for an event id or words that break §4.1 or §4.4.
   */
  async fire(input: WakeFireInput): Promise<WakeFireAnswer> {
    const eventId = checkedEventId(input.eventId);
    const effects = this.effects;
    if (!effects)
      throw new Error('This wake store was opened without the outbox, so it cannot fire.');
    const held = this.get(input.registrationId, input.extensionId);
    if (!held) throw new WakeStoreError('not_found', 'No such registration.');
    const answer = await this.fireLocked(held.sessionId, input, eventId, effects);
    if (answer !== 'moved') return answer;
    // Re-keyed or carried while it waited for the lock: once more, under the chat it moved to.
    const moved = this.get(input.registrationId, input.extensionId);
    if (!moved) throw new WakeStoreError('not_found', 'No such registration.');
    const again = await this.fireLocked(moved.sessionId, input, eventId, effects);
    if (again === 'moved')
      throw new Error('This registration moved twice while firing. Fire again.');
    return again;
  }

  /**
   * One fire's transaction under `chatKey`'s lock, or `moved` when the
   * registration no longer names that chat: nothing is written outside its chat's lock.
   */
  private fireLocked(
    chatKey: string,
    input: WakeFireInput,
    eventId: string,
    effects: WakeOutbox
  ): Promise<WakeFireAnswer | 'moved'> {
    return this.chatLock(chatKey, () =>
      this.transaction(() => {
        const registration = this.get(input.registrationId, input.extensionId);
        if (registration && registration.sessionId !== chatKey) return 'moved' as const;
        return fireInTransaction(
          {
            db: this.db,
            effects,
            now: this.now(),
            nextId: this.nextId,
            registration,
            repeatOf: this.fireOf(input.registrationId, eventId)?.id,
            rateReached: () => this.fireRateReached(input.registrationId),
          },
          { ...input, eventId }
        );
      })
    );
  }

  /**
   * One fire, or `undefined`.
   *
   * @param fireId - The fire.
   */
  fireById(fireId: string): WakeFire | undefined {
    const row = this.db.select().from(wakeFires).where(eq(wakeFires.id, fireId)).get();
    return row ? toWakeFire(row) : undefined;
  }

  /**
   * Whether an earlier fire of the same registration has neither a run nor an
   * outcome, so this one must wait behind it (§5.3 step 2): every fire of one
   * registration reaches its chat in the order it was saved.
   *
   * @param fire - The fire about to be delivered.
   */
  earlierFireWaits(fire: Pick<WakeFire, 'id' | 'registrationId'>): boolean {
    return (
      this.db
        .select({ id: wakeFires.id })
        .from(wakeFires)
        .where(
          and(
            eq(wakeFires.registrationId, fire.registrationId),
            lt(wakeFires.id, fire.id),
            isNull(wakeFires.runId),
            isNull(wakeFires.outcome)
          )
        )
        .get() !== undefined
    );
  }

  /**
   * Write the run a fire's wake made (§5.3 step 6), inside the transaction
   * that made it. A fire that already has a run or an outcome keeps it.
   *
   * @param fireId - The fire.
   * @param runId - Its run.
   */
  recordFireRun(fireId: string, runId: string): void {
    this.db
      .update(wakeFires)
      .set({ runId })
      .where(and(eq(wakeFires.id, fireId), isNull(wakeFires.runId), isNull(wakeFires.outcome)))
      .run();
  }

  /**
   * Drop a fire that will never have a run (§5.3 steps 3 and 5): its chat may
   * not be woken, or the space face refused its start.
   *
   * @param fireId - The fire.
   */
  dropFire(fireId: string): void {
    this.db
      .update(wakeFires)
      .set({ outcome: 'dropped' })
      .where(and(eq(wakeFires.id, fireId), isNull(wakeFires.runId), isNull(wakeFires.outcome)))
      .run();
  }

  /**
   * Mark a fire whose `wake_chat` effect passed its deadline before it made a
   * run (§5.4): outcome `expired`, inside the expiry's transaction, so it never
   * holds a later fire of its registration.
   *
   * @param fireId - The fire.
   */
  expireFire(fireId: string): void {
    this.db
      .update(wakeFires)
      .set({ outcome: 'expired' })
      .where(and(eq(wakeFires.id, fireId), isNull(wakeFires.runId), isNull(wakeFires.outcome)))
      .run();
  }

  /**
   * End one registration `chat_gone` when it is still `active` (move 5): its
   * chat is bound to a room, or the computer refused its wake because the chat
   * is not there or may not be woken (§5.3). Nobody is told.
   *
   * @param id - The registration.
   * @returns Whether it ended now.
   */
  endForUnreachableChat(id: string): boolean {
    const ended =
      this.transaction(
        () =>
          this.db
            .update(wakeRegistrations)
            .set({
              state: 'ended',
              endedBy: 'chat_gone',
              endedAt: new Date(this.now()).toISOString(),
            })
            .where(and(eq(wakeRegistrations.id, id), eq(wakeRegistrations.state, 'active')))
            .run().changes
      ) > 0;
    if (ended)
      logger.info('[wakes] a watch ended: its chat cannot be woken', { registrationId: id });
    return ended;
  }

  /** A registration's fire for one event id, read inside the fire's transaction. */
  private fireOf(registrationId: string, eventId: string): WakeFire | undefined {
    const row = this.db
      .select()
      .from(wakeFires)
      .where(and(eq(wakeFires.registrationId, registrationId), eq(wakeFires.eventId, eventId)))
      .get();
    return row ? toWakeFire(row) : undefined;
  }

  /**
   * The chat's canonical key changed: every registration of it, ended ones
   * too, follows the new key, and so do the open `wake_chat` effects of its
   * fires, in the same transaction (§6.7, "Re-keyed").
   *
   * @param fromChatKey - The key they were kept under.
   * @param toChatKey - The key they are kept under now.
   * @returns How many moved.
   */
  rekeyChat(fromChatKey: string, toChatKey: string): number {
    if (fromChatKey === toChatKey) return 0;
    // A merge may leave the key above 20 active; accepted, since a re-key is the same chat.
    return this.transaction(() => {
      this.effects?.moveOpenWakes(fromChatKey, toChatKey, [WATCHER_WAKE_KEY_PREFIX]);
      return this.db
        .update(wakeRegistrations)
        .set({ sessionId: toChatKey })
        .where(eq(wakeRegistrations.sessionId, fromChatKey))
        .run().changes;
    });
  }

  /**
   * The chat's work went on in a new chat on another account: its `active`
   * registrations move there, in one transaction, so later fires wake the new
   * chat (§6.7, "Carried"), with the open `wake_chat` effects of their fires.
   * Ended ones, and their waiting wakes, stay where they ended.
   *
   * @param fromChatKey - The old chat.
   * @param toChatKey - The new chat.
   * @returns How many moved.
   */
  carryChat(fromChatKey: string, toChatKey: string): number {
    if (fromChatKey === toChatKey) return 0;
    return this.transaction(() => {
      const active = and(
        eq(wakeRegistrations.sessionId, fromChatKey),
        eq(wakeRegistrations.state, 'active')
      );
      const ids = this.db
        .select({ id: wakeRegistrations.id })
        .from(wakeRegistrations)
        .where(active)
        .all()
        .map((row) => row.id);
      this.effects?.moveOpenWakes(
        fromChatKey,
        toChatKey,
        ids.map((id) => watcherWakeKey(id, ''))
      );
      return this.db.update(wakeRegistrations).set({ sessionId: toChatKey }).where(active).run()
        .changes;
    });
  }

  /**
   * The chat is gone: its `active` registrations end `chat_gone` (move 5),
   * and nobody is told, since there is no chat to tell (§4.5, §6.7).
   *
   * @param chatKey - The chat.
   * @returns How many ended.
   */
  endForGoneChat(chatKey: string): number {
    const ended = this.transaction(
      () =>
        this.db
          .update(wakeRegistrations)
          .set({
            state: 'ended',
            endedBy: 'chat_gone',
            endedAt: new Date(this.now()).toISOString(),
          })
          .where(
            and(eq(wakeRegistrations.sessionId, chatKey), eq(wakeRegistrations.state, 'active'))
          )
          .run().changes
    );
    if (ended > 0) logger.info('[wakes] a gone chat’s watches ended', { chatKey, ended });
    return ended;
  }

  /** How many `active` registrations match `scope`. */
  private activeCount(scope: SQL): number {
    return (
      this.db
        .select({ value: count() })
        .from(wakeRegistrations)
        .where(and(scope, eq(wakeRegistrations.state, 'active')))
        .get()?.value ?? 0
    );
  }
}

/**
 * The whole tag block. `\p{Cf}` misses its unassigned code points (U+E0000,
 * U+E0002 to U+E001F), which still render as nothing.
 */
const TAG_CHARACTER = /[\u{E0000}-\u{E007F}]/u;

/**
 * A label as §4.4 allows it: 1 to 80 characters on one line, with no control
 * or invisible characters, since a person reads it as plain text.
 *
 * @param label - The label asked for.
 * @throws {WakeStoreError} `invalid_input` otherwise.
 */
function checkedLabel(label: string): string {
  const chars = [...label].length;
  if (label.trim().length === 0 || chars > WAKE_LIMITS.labelMaxChars) {
    throw new WakeStoreError(
      'invalid_input',
      `A label is 1 to ${WAKE_LIMITS.labelMaxChars} characters.`
    );
  }
  if (CONTROL_CHARACTER.test(label) || /[\u2028\u2029]/.test(label)) {
    throw new WakeStoreError('invalid_input', 'A label is one line of plain text.');
  }
  if (INVISIBLE_CHARACTER.test(label) || TAG_CHARACTER.test(label)) {
    throw new WakeStoreError('invalid_input', 'This label has a hidden character.');
  }
  return label;
}

/**
 * A deadline as §4.4 allows it: seven days after now when none is asked for;
 * otherwise at least a minute away and at most thirty days.
 *
 * @param notAfter - The deadline asked for, epoch ms.
 * @param now - Now, epoch ms.
 * @throws {WakeStoreError} `invalid_input` otherwise, naming the limit.
 */
function checkedDeadline(notAfter: number | undefined, now: number): number {
  if (notAfter === undefined) return now + WAKE_LIMITS.defaultDeadlineMs;
  if (!Number.isSafeInteger(notAfter)) {
    throw new WakeStoreError('invalid_input', 'A deadline is a time in epoch milliseconds.');
  }
  if (notAfter - now < WAKE_LIMITS.minDeadlineMs) {
    throw new WakeStoreError('invalid_input', 'A deadline must be at least a minute away.');
  }
  if (notAfter - now > WAKE_LIMITS.maxDeadlineMs) {
    throw new WakeStoreError('invalid_input', 'A deadline can be at most thirty days away.');
  }
  return notAfter;
}

/**
 * What a registration watches, as its canonical entity reference, or `null`
 * when it is absent, too long or not a reference (§4.1).
 *
 * @param watches - What the mini app said it watches.
 */
function watchesRefOf(watches: string | null | undefined): string | null {
  if (!watches || watches.length > WAKE_LIMITS.watchesMaxChars) return null;
  const parsed = parseEntityRef(watches);
  if (!parsed.ok) return null;
  try {
    const canonical = formatEntityRef(parsed.value);
    return canonical.length <= WAKE_LIMITS.watchesMaxChars ? canonical : null;
  } catch {
    return null;
  }
}
