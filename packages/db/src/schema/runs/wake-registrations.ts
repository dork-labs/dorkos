import { sql } from 'drizzle-orm';
import { check, index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

/** A registration's states (spec `one-wake-and-watchers` §4.2). Every state but `active` is an end. */
export const WAKE_REGISTRATION_STATES = [
  'active',
  'fired',
  'expired',
  'cancelled',
  'ended',
] as const;

/** What ended a registration (§4.1), in the order of the moves that write them (§4.2). */
export const WAKE_END_CAUSES = [
  'fire',
  'deadline',
  'agent',
  'person',
  'app',
  'app_removed',
  'chat_gone',
] as const;

/**
 * Which causes each end state may carry (§4.2): `fired` by a fire (move 2),
 * `expired` by its deadline (3), `cancelled` by the asking agent, a person or
 * the mini app (4), `ended` by the mini app's removal or the chat going (5).
 */
export const WAKE_END_CAUSES_BY_STATE = {
  fired: ['fire'],
  expired: ['deadline'],
  cancelled: ['agent', 'person', 'app'],
  ended: ['app_removed', 'chat_gone'],
} as const;

/** Who asked for a registration (§4.1). A later person path (§4.6) adds `person`. */
export const WAKE_ASKERS = ['tool_call'] as const;

/**
 * Why a fire has no run (§4.1): `dropped` (the chat is gone or may not be
 * woken, or the start was refused), `expired` (its effect passed its
 * deadline) or `kept` (its watch is held by a beat's chat, which is never
 * woken: the fire waits for the agent's next beat, §10.4 gap 4). A kept
 * fire's beat reads it by setting its run and clearing this.
 */
export const WAKE_FIRE_OUTCOMES = ['dropped', 'expired', 'kept'] as const;

/** `'a', 'b', ...` for a CHECK over one of the word lists above. Source-owned literals only. */
const words = (list: readonly string[]) => sql.raw(list.map((word) => `'${word}'`).join(', '));

/**
 * One request to be woken (spec `one-wake-and-watchers` §4, DOR-3563): a mini
 * app holds it, and the chat it names is woken when the mini app fires it.
 *
 * `session_id` is the chat by its canonical key, set from the tool call's
 * chat, never from a mini app's input; it moves only when the chat is
 * re-keyed or carried to another account (§6.7). `not_after` and
 * `last_fired_at` are epoch ms, compared with the clock; the other times are
 * ISO 8601 text, as the rest of the machine store.
 *
 * Only `apps/server/src/services/runs/wakes/` reads or writes this table and
 * {@link wakeFires} (§4.3), and a test there fails on any other reference.
 * They live in this computer's store beside `turn_runs` and `turn_effects`,
 * because a fire writes its `turn_effects` row in the same transaction (§5.2),
 * and move to the space store with them (ADR 261122-173853).
 */
export const wakeRegistrations = sqliteTable(
  'wake_registrations',
  {
    /** A ULID, minted by the core at `register`. The mini app holds it. */
    id: text('id').primaryKey(),
    /** The chat to wake, by its canonical key. */
    sessionId: text('session_id').notNull(),
    /** The mini app that holds it. */
    extensionId: text('extension_id').notNull(),
    /** 1 to 80 characters, one line: what a person reads. */
    label: text('label').notNull(),
    /** What it watches, as a canonical entity reference, at most 200 characters; else NULL. */
    watchesRef: text('watches_ref'),
    /** Epoch ms: the deadline. */
    notAfter: integer('not_after').notNull(),
    /** Ends after its first fire. */
    once: integer('once', { mode: 'boolean' }).notNull().default(false),
    /** The Mesh id of the agent whose tool call made it, when known. */
    askedByAgentId: text('asked_by_agent_id'),
    /** The run of that tool call, once the tools port names runs. */
    askedByRunId: text('asked_by_run_id'),
    /** The background work it came from, after that work's turn ended. */
    askedByBackgroundWorkId: text('asked_by_background_work_id'),
    /** One of {@link WAKE_ASKERS}. */
    askedBy: text('asked_by', { enum: WAKE_ASKERS }).notNull(),
    /** One of {@link WAKE_REGISTRATION_STATES}. */
    state: text('state', { enum: WAKE_REGISTRATION_STATES }).notNull().default('active'),
    /** One of {@link WAKE_END_CAUSES}, once it ended. */
    endedBy: text('ended_by', { enum: WAKE_END_CAUSES }),
    /** How many fires it has had. */
    fireCount: integer('fire_count').notNull().default(0),
    /** Epoch ms of its last fire. */
    lastFiredAt: integer('last_fired_at'),
    createdAt: text('created_at').notNull(),
    endedAt: text('ended_at'),
  },
  (t) => [
    index('wake_registrations_chat_idx').on(t.sessionId, t.state),
    index('wake_registrations_extension_idx').on(t.extensionId, t.state),
    // The deadline sweep's read.
    index('wake_registrations_deadline_idx').on(t.state, t.notAfter),
    check('wake_registrations_state', sql`${t.state} IN (${words(WAKE_REGISTRATION_STATES)})`),
    check(
      'wake_registrations_ended_by',
      sql`${t.endedBy} IS NULL OR ${t.endedBy} IN (${words(WAKE_END_CAUSES)})`
    ),
    check('wake_registrations_asked_by', sql`${t.askedBy} IN (${words(WAKE_ASKERS)})`),
    // An active registration has no end; an ended one has the cause its state
    // allows (§4.2), built from {@link WAKE_END_CAUSES_BY_STATE} so the two cannot drift.
    check(
      'wake_registrations_end',
      sql`(${t.state} = 'active' AND ${t.endedBy} IS NULL AND ${t.endedAt} IS NULL) OR (${t.state} <> 'active' AND ${t.endedAt} IS NOT NULL AND (${sql.join(
        Object.entries(WAKE_END_CAUSES_BY_STATE).map(
          ([state, causes]) =>
            sql`(${t.state} = ${sql.raw(`'${state}'`)} AND ${t.endedBy} IN (${words(causes)}))`
        ),
        sql` OR `
      )}))`
    ),
    check('wake_registrations_fire_count', sql`${t.fireCount} >= 0`),
  ]
);

/**
 * One row per event a mini app fired, and one per ended notice the core
 * writes (spec `one-wake-and-watchers` §4.1, §6.5). The words are kept byte
 * for byte, already fenced; whether the wake ran is read from its run, never
 * copied here. A second fire of one event for one registration is refused by
 * `wake_fires_event_unique`, which is how a repeat is one wake (§3, K2).
 */
export const wakeFires = sqliteTable(
  'wake_fires',
  {
    /** A ULID, monotonic within a process, so a registration's fires sort in the order saved. */
    id: text('id').primaryKey(),
    /** The registration it belongs to. */
    registrationId: text('registration_id').notNull(),
    /** The mini app's id for the event, `[A-Za-z0-9._:-]{1,128}`; `dorkos.` ids are the core's. */
    eventId: text('event_id').notNull(),
    /** The words as the agent will read them, already fenced. */
    content: text('content').notNull(),
    /** The nonce in `content`. */
    fenceNonce: text('fence_nonce').notNull(),
    /** The run the `wake_chat` handler made for it. */
    runId: text('run_id'),
    /** One of {@link WAKE_FIRE_OUTCOMES}, only for a fire that has no run. */
    outcome: text('outcome', { enum: WAKE_FIRE_OUTCOMES }),
    firedAt: text('fired_at').notNull(),
  },
  (t) => [
    uniqueIndex('wake_fires_event_unique').on(t.registrationId, t.eventId),
    check(
      'wake_fires_outcome',
      sql`${t.outcome} IS NULL OR ${t.outcome} IN (${words(WAKE_FIRE_OUTCOMES)})`
    ),
    // A fire has a run or an outcome, never both (§4.1).
    check('wake_fires_run_or_outcome', sql`${t.runId} IS NULL OR ${t.outcome} IS NULL`),
  ]
);

/** A row of {@link wakeRegistrations}. */
export type WakeRegistrationRow = typeof wakeRegistrations.$inferSelect;
/** An insert into {@link wakeRegistrations}. */
export type NewWakeRegistrationRow = typeof wakeRegistrations.$inferInsert;
/** A row of {@link wakeFires}. */
export type WakeFireRow = typeof wakeFires.$inferSelect;
/** An insert into {@link wakeFires}. */
export type NewWakeFireRow = typeof wakeFires.$inferInsert;
