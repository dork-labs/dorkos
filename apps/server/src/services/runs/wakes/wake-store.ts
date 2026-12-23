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
 * records what delivery needs of a fire (§5.3). An end the asking chat must
 * hear of writes the ended notice in its own transaction, and a registration
 * is saved with the effect that ends it at its deadline (`wake-ended.ts`).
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
import { logger } from '../../../lib/logger.js';
import {
  dropKeptOfEndedWatch,
  keepFireForBeat,
  keptForBeat,
  readKeptFire,
  refuseFireForBeat,
  stillKeptFires,
  type AppOn,
  type BeatItemRefusedLine,
  type BeatItemsDroppedLine,
  type BeatOfChat,
  type KeptBeatItem,
} from './beat-items.js';
import { checkedDeadline, checkedLabel, watchesRefOf } from './wake-checks.js';
import { deadlineEffect, endedLineFor, writeEndedNotice } from './wake-ended.js';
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
export type { BeatOfChat, KeptBeatItem } from './beat-items.js';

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
  /** A mini app's manifest name, for an ended notice's fence; its id when absent. */
  appNameOf?: (extensionId: string) => string | undefined;
  /**
   * The audit trail: where a `chat_gone` end is recorded, since nobody is told
   * (§4.5), and where a beat's kept items dropped past their bound are (§10.4).
   */
  audit?: (line: WakeAuditLine) => void;
}

/**
 * One audit line the store writes, in the shape the audit trail takes: a
 * watch that ended with nobody told, or a beat's kept items dropped past their bound.
 *
 * @internal Exported for testing.
 */
export type WakeAuditLine = WatchEndedAuditLine | BeatItemsDroppedLine | BeatItemRefusedLine;

/** The audit line for a watch that ended `chat_gone`. */
interface WatchEndedAuditLine {
  source: { surface: 'system' };
  action: 'wake.watch_ended';
  operation: 'modify';
  outcome: 'ok';
  target: { type: 'wake_registration'; id: string; name: string };
  change: { field: 'state'; before: 'active'; after: 'ended' }[];
  summary: string;
}

/** What {@link WakeStore.expireAtDeadline} found. */
export type DeadlineAnswer = 'expired' | 'ended' | { notYet: number };

/** The lock when none is handed in: the transaction alone. */
const NO_LOCK: ChatLock = (_chatKey, fn) => Promise.resolve(fn());

/** The registrations over the machine store's `wake_registrations` and `wake_fires` tables. */
export class WakeStore {
  private readonly now: () => number;
  private readonly effects: WakeStoreOptions['effects'];
  private readonly chatLock: ChatLock;
  private readonly appNameOf: NonNullable<WakeStoreOptions['appNameOf']>;
  private readonly audit: WakeStoreOptions['audit'];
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
    this.appNameOf = opts.appNameOf ?? (() => undefined);
    this.audit = opts.audit;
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
   * Make a registration (move 1 of §4.2), `active`, within the limits of §4.4,
   * with the outbox's effect that ends it at its deadline (`wake-ended.ts`).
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
      const saved = this.get(id)!;
      this.effects?.insert(deadlineEffect(saved));
      return saved;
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
   * with a cause its end state allows. An end state never moves. An end the
   * asking chat must hear of (§4.5) writes its ended notice in the same transaction.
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
      return this.endActive(current, to, by);
    });
  }

  /**
   * The deadline's move (move 3): a registration still `active` whose
   * `not_after` has passed becomes `expired`, with its ended notice, in one
   * transaction. Safe to repeat: an ended one is left alone.
   *
   * @param id - The registration.
   * @returns `expired` when it moved now; `ended` when it was gone or had
   *   already ended; `notYet` with its deadline when that is still ahead.
   */
  expireAtDeadline(id: string): DeadlineAnswer {
    return this.transaction(() => {
      const current = this.get(id);
      if (current?.state !== 'active') return 'ended';
      if (current.notAfter > this.now()) return { notYet: current.notAfter };
      this.endActive(current, 'expired', 'deadline');
      return 'expired';
    });
  }

  /** A mini app's name for a notice; its id when the lookup has none or fails. */
  private appNameFor(extensionId: string): string {
    try {
      return this.appNameOf(extensionId) ?? extensionId;
    } catch {
      return extensionId;
    }
  }

  /** Move an `active` registration to its end, with the notice its chat is owed. In a transaction. */
  private endActive(
    current: WakeRegistration,
    to: WakeEndState,
    by: WakeEndCause
  ): WakeRegistration {
    const line = endedLineFor(by);
    if (line !== undefined && !this.effects) {
      throw new Error('This wake store was opened without the outbox, so it cannot tell a chat.');
    }
    const now = this.now();
    const endedAt = new Date(now).toISOString();
    this.db
      .update(wakeRegistrations)
      .set({ state: to, endedBy: by, endedAt })
      .where(and(eq(wakeRegistrations.id, current.id), eq(wakeRegistrations.state, 'active')))
      .run();
    // A person's Stop, or its app's, takes the fires it kept for a beat; its ended notice still goes.
    dropKeptOfEndedWatch(this.db, current.id, by);
    if (line !== undefined && this.effects) {
      const appName = this.appNameFor(current.extensionId);
      writeEndedNotice(
        { db: this.db, effects: this.effects, now, nextId: this.nextId, appName },
        current,
        line
      );
    }
    return { ...current, state: to, endedBy: by, endedAt };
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
    if (answer !== 'moved') return answered(answer);
    // Re-keyed or carried while it waited for the lock: once more, under the chat it moved to.
    const moved = this.get(input.registrationId, input.extensionId);
    if (!moved) throw new WakeStoreError('not_found', 'No such registration.');
    const again = await this.fireLocked(moved.sessionId, input, eventId, effects);
    // Two tries, never a loop. A move is no new code for a mini app: nothing saved, fire again.
    if (again === 'moved') {
      throw new WakeStoreError(
        'rate_limited',
        'This watch moved while firing. Nothing was saved. Fire again.'
      );
    }
    return answered(again);
  }

  /**
   * One fire's transaction under `chatKey`'s lock, or `moved` when the
   * registration no longer names that chat: nothing is written outside its chat's lock.
   * A new fire for a watch still `active` past its deadline ends it there (`late`): the
   * deadline holds even when its own effect has not run yet.
   */
  private fireLocked(
    chatKey: string,
    input: WakeFireInput,
    eventId: string,
    effects: WakeOutbox
  ): Promise<WakeFireAnswer | 'moved' | 'late'> {
    return this.chatLock(chatKey, () =>
      this.transaction(() => {
        const registration = this.get(input.registrationId, input.extensionId);
        if (registration && registration.sessionId !== chatKey) return 'moved' as const;
        const repeatOf = this.fireOf(input.registrationId, eventId)?.id;
        if (
          repeatOf === undefined &&
          registration?.state === 'active' &&
          registration.notAfter <= this.now()
        ) {
          this.endActive(registration, 'expired', 'deadline');
          return 'late' as const;
        }
        return fireInTransaction(
          {
            db: this.db,
            effects,
            now: this.now(),
            nextId: this.nextId,
            registration,
            repeatOf,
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
   * Keep a fire for its beat's next tick instead of starting a turn (§10.4
   * gap 4): its watch is held by a beat's chat. The agent's oldest kept fires
   * past the bound are dropped, with one audit line.
   *
   * @param fireId - The fire.
   * @param beat - The agent whose beat the chat is, and its beat chats.
   * @returns Whether it was kept now, and how many older ones were dropped.
   */
  keepFireForBeat(fireId: string, beat: BeatOfChat): { kept: boolean; dropped: number } {
    return this.transaction(() => keepFireForBeat(this.db, fireId, beat, this.audit));
  }

  /**
   * The kept fires these beat chats' watches hold, oldest first (§10.4 gap 4).
   * With `appOn`, those of a mini app that is off or gone are dropped, not shown.
   *
   * @param chatKeys - An agent's beat chats.
   * @param limit - At most this many.
   * @param appOn - Whether a mini app is on.
   */
  keptForBeat(chatKeys: readonly string[], limit: number, appOn?: AppOn): KeptBeatItem[] {
    return this.transaction(() => keptForBeat(this.db, chatKeys, limit, appOn));
  }

  /**
   * Which of a beat's fires are still kept as its turn starts (O13): one
   * dropped while the beat waited, or whose mini app is off, is not.
   *
   * @param fireIds - The fires the beat's prompt carried.
   * @param appOn - Whether a mini app is on.
   */
  stillKept(fireIds: readonly string[], appOn?: AppOn): Set<string> {
    return this.transaction(() => stillKeptFires(this.db, fireIds, appOn));
  }

  /**
   * Drop a fire for a beat's chat that DorkOS could not confirm was the beat's
   * own agent's watch, end that watch `chat_gone`, and record it (Security, O13).
   *
   * @param fireId - The fire.
   * @param registrationId - Its registration.
   * @returns Whether the watch ended now.
   */
  refuseFireForBeat(fireId: string, registrationId: string): boolean {
    const endedAt = new Date(this.now()).toISOString();
    return this.transaction(() =>
      refuseFireForBeat(this.db, fireId, registrationId, endedAt, this.audit)
    );
  }

  /**
   * Mark a kept fire read by the beat's run that read it, once.
   *
   * @param fireId - The fire.
   * @param runId - The beat's run.
   * @returns Whether it was still kept.
   */
  readKeptFire(fireId: string, runId: string): boolean {
    return this.transaction(() => readKeptFire(this.db, fireId, runId));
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
    if (ended) {
      logger.info('[wakes] a watch ended: its chat cannot be woken', { registrationId: id });
      this.auditChatGone([id], 'its chat can’t be woken');
    }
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
    const active = and(
      eq(wakeRegistrations.sessionId, chatKey),
      eq(wakeRegistrations.state, 'active')
    );
    const ids = this.transaction(() => {
      const found = this.db
        .select({ id: wakeRegistrations.id })
        .from(wakeRegistrations)
        .where(active)
        .all()
        .map((row) => row.id);
      this.db
        .update(wakeRegistrations)
        .set({ state: 'ended', endedBy: 'chat_gone', endedAt: new Date(this.now()).toISOString() })
        .where(active)
        .run();
      return found;
    });
    if (ids.length > 0) {
      logger.info('[wakes] a gone chat’s watches ended', { chatKey, ended: ids.length });
      this.auditChatGone(ids, 'its chat is gone');
    }
    return ids.length;
  }

  /**
   * The audit line for watches that ended `chat_gone`: nobody is told, so the
   * trail is where a person finds it (§4.5).
   */
  private auditChatGone(ids: readonly string[], why: string): void {
    for (const id of ids) {
      this.audit?.({
        source: { surface: 'system' },
        action: 'wake.watch_ended',
        operation: 'modify',
        outcome: 'ok',
        target: { type: 'wake_registration', id, name: id },
        change: [{ field: 'state', before: 'active', after: 'ended' }],
        summary: `A watch ended: ${why}. Nobody was told.`,
      });
    }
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

/** A fire's answer, or the refusal of a late one, whose watch its transaction just ended. */
function answered(answer: WakeFireAnswer | 'late'): WakeFireAnswer {
  if (answer === 'late') {
    throw new WakeStoreError('ended', 'This registration already ended: it is past its deadline.');
  }
  return answer;
}
