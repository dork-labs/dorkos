import { sql } from 'drizzle-orm';
import { check, index, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

/**
 * What an edge says about its two ends, read "from <relation> to":
 *
 * - `started`: a chat asked for another chat to be started, recorded in the
 *   step that recorded the start. The child may never have launched (a start
 *   cancelled before its chat ran keeps its link), so readers go through the
 *   lineage query (W3, DOR-4969), which shows it as never started or leaves it
 *   out. A carry to another account is a move, not a start, and is never
 *   written as `started`.
 * - `claims`: a chat took a claim on a ticket or pull request (DOR-4972): one
 *   row per claim, written in the step that took the lock in `work_claims`. A
 *   program (`dork:program:<key id>`) takes one the same way, in the step that
 *   took the lock in `work_program_claims` (DOR-5463).
 * - `released`: a chat's or a program's claim on a ticket or pull request
 *   ended (DOR-4972): released, lapsed, handed over, cleaned up or ended with
 *   its key, one row per end. With `claims`, it makes a claim's span; `source`
 *   says what wrote the row.
 * - `opened`: a chat opened a pull request, a branch or a worktree.
 * - `works_on`: a chat works on a ticket, a pull request or a branch.
 * - `belongs_to`: a thing belongs to another (a run to the chat it ran in).
 * - `produced`: a chat produced a thing (a to-do, a room entry).
 * - `forked_from`: a chat is a fork of another chat.
 * - `rekeyed_from`: a chat's id replaced an older id of the same chat (ADR-0267).
 *
 * New relations are added, never reinterpreted.
 */
export const WORK_LINK_RELATIONS = [
  'started',
  'claims',
  'opened',
  'works_on',
  'belongs_to',
  'produced',
  'forked_from',
  'rekeyed_from',
  'released',
] as const;

/** One of {@link WORK_LINK_RELATIONS}. */
export type WorkLinkRelation = (typeof WORK_LINK_RELATIONS)[number];

/**
 * The relations that record a span of time, not a lasting fact (DOR-4972): a
 * chat may claim and release one ticket many times, so these rows are unique
 * by their time as well (`work_links_span_unique`), and every other relation
 * stays one row per edge (`work_links_edge_unique`).
 */
export const WORK_LINK_SPAN_RELATIONS = ['claims', 'released'] as const;

/** One of {@link WORK_LINK_SPAN_RELATIONS}. */
export type WorkLinkSpanRelation = (typeof WORK_LINK_SPAN_RELATIONS)[number];

/**
 * The two triggers that keep `work_links` append-only, as the migrations write
 * them. Drizzle does not know triggers exist, so a migration that rebuilds the
 * table drops them, and must end with these statements, copied exactly (its
 * test, `work-links-triggers.test.ts`, holds every migration to that).
 */
export const WORK_LINKS_APPEND_ONLY_TRIGGERS: readonly string[] = (
  ['UPDATE', 'DELETE'] as const
).map(
  (operation) =>
    `CREATE TRIGGER \`work_links_append_only_${operation.toLowerCase()}\`\n` +
    `BEFORE ${operation} ON \`work_links\`\n` +
    `BEGIN\n\tSELECT RAISE(ABORT, 'work links are append-only');\nEND;`
);

/** The longest stored reference: a worktree's 255-character name with its prefix fits. */
export const WORK_LINK_REF_MAX_LENGTH = 300;

/** The longest `source` word. */
export const WORK_LINK_SOURCE_MAX_LENGTH = 32;

const relationList = sql.raw(WORK_LINK_RELATIONS.map((relation) => `'${relation}'`).join(', '));
const spanList = sql.raw(WORK_LINK_SPAN_RELATIONS.map((relation) => `'${relation}'`).join(', '));

/**
 * The work graph's edges (DOR-4968, W2): one row per fact "this chat started,
 * claims, opened, works on or produced that thing", written once, at the moment
 * of the action, by the code that performs it.
 *
 * Append-only: rows are inserted and read, never changed. Two triggers, written
 * by hand in migration `20261124200641_dor4968_work_links`, refuse every UPDATE
 * and DELETE, as `audit_events` does. Drizzle does not know they exist, so a
 * later migration that rebuilds this table must recreate them
 * ({@link WORK_LINKS_APPEND_ONLY_TRIGGERS}; DOR-4972's rebuild did). An exact
 * repeat of an edge (same `from_ref`, `relation` and `to_ref`) is the same fact
 * and lands no second row (`work_links_edge_unique`); its first `recorded_at`
 * stands. A span relation ({@link WORK_LINK_SPAN_RELATIONS}) is unique by its
 * time too (`work_links_span_unique`): its `recorded_at` is the transition's
 * own time from the claim, so a repeated write of one transition lands nothing
 * and a later claim of the same ticket by the same chat lands a row of its own.
 *
 * Both ends are stored as one canonical text spelling of an entity reference
 * (`@dorkos/shared/entity-ref`), encoded and decoded by the server's
 * `services/work-graph/work-link-ref.ts`: `dork:chat:<id>` for a DorkOS kind, `DOR-1234`,
 * `owner/repo#42` or `PR #42` for a ticket or pull request, and
 * `branch:<name>` or `worktree:<name>` for the two kinds that have no
 * self-describing text form.
 *
 * Holds ids and refs only, never message text. A branch name is stored as
 * given, so write sites must not pass private names.
 *
 * Lives in this computer's store for now; its move to the space store is
 * DOR-5139 (ADR 261122-173853).
 */
export const workLinks = sqliteTable(
  'work_links',
  {
    /** A ULID. */
    id: text('id').primaryKey(),
    /** The edge's subject, as a stored entity reference. */
    fromRef: text('from_ref').notNull(),
    /** The edge's object, as a stored entity reference. */
    toRef: text('to_ref').notNull(),
    /** One of {@link WORK_LINK_RELATIONS}. */
    relation: text('relation', { enum: WORK_LINK_RELATIONS }).notNull(),
    /** When the edge was first recorded (ISO 8601). */
    recordedAt: text('recorded_at').notNull(),
    /** The chat whose action recorded it, or NULL for the server's own bookkeeping. */
    recordingChatId: text('recording_chat_id'),
    /** What wrote it, as one short word: `server`, `open-pr`, `flow`, ... */
    source: text('source').notNull(),
    /**
     * The turn marks of the chat's turn that recorded it (DOR-5264,
     * `specs/turn-marks`): JSON `{ outsider?: true, teammate?: [...] }`, read
     * from the live turn when the edge is written. `{}` for a known unmarked
     * turn; NULL for the server's own bookkeeping, a write no turn made, and
     * rows from before this column. Added by `ALTER TABLE ADD`, so the
     * append-only triggers stand.
     */
    turnMarks: text('turn_marks'),
  },
  (table) => [
    uniqueIndex('work_links_edge_unique')
      .on(table.fromRef, table.relation, table.toRef)
      .where(sql`"relation" NOT IN (${spanList})`),
    uniqueIndex('work_links_span_unique')
      .on(table.fromRef, table.relation, table.toRef, table.recordedAt)
      .where(sql`"relation" IN (${spanList})`),
    index('work_links_to_idx').on(table.toRef, table.relation),
    check('work_links_relation', sql`${table.relation} IN (${relationList})`),
    check(
      'work_links_from_length',
      sql`length(${table.fromRef}) BETWEEN 1 AND ${sql.raw(String(WORK_LINK_REF_MAX_LENGTH))}`
    ),
    check(
      'work_links_to_length',
      sql`length(${table.toRef}) BETWEEN 1 AND ${sql.raw(String(WORK_LINK_REF_MAX_LENGTH))}`
    ),
    check('work_links_not_self', sql`${table.fromRef} <> ${table.toRef}`),
    check(
      'work_links_source',
      sql`length(${table.source}) BETWEEN 1 AND ${sql.raw(String(WORK_LINK_SOURCE_MAX_LENGTH))}`
    ),
    check(
      'work_links_recording_chat_length',
      sql`${table.recordingChatId} IS NULL OR length(${table.recordingChatId}) BETWEEN 1 AND 64`
    ),
  ]
);

/** A row of {@link workLinks}. */
export type WorkLinkRow = typeof workLinks.$inferSelect;
