/**
 * A program's identity beside its API key (spec `send-to-an-agent` §8.1,
 * DOR-5313): the level, the "words are trusted" switch and the reach its owner
 * set for it, and the one mark a key can carry that makes it no program at all.
 *
 * The key itself, with its name, lives in Better Auth's `apikey` table and is
 * written there by Better Auth. These rows have one writer, the owner's own
 * capabilities, so a trust setting never has a second writer that leaves no
 * DorkOS audit record. A row goes with its key (`ON DELETE CASCADE`).
 *
 * @module db/schema/programs/program-callers
 */
import { sql } from 'drizzle-orm';
import { check, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

import { apikey } from '../auth.js';

/** What a program may read: its own conversations, or all chats (spec §8.7). */
export const PROGRAM_REACHES = ['own', 'all'] as const;

/** One of {@link PROGRAM_REACHES}. */
export type ProgramReach = (typeof PROGRAM_REACHES)[number];

/**
 * The marks a key can carry. `legacy-mcp`: the old `config.mcp.apiKey`, seeded
 * into the key table, which is a peer and never a program (spec §6.2).
 */
export const CREDENTIAL_MARKS = ['legacy-mcp'] as const;

/** One of {@link CREDENTIAL_MARKS}. */
export type CredentialMark = (typeof CREDENTIAL_MARKS)[number];

const reachList = sql.raw(PROGRAM_REACHES.map((reach) => `'${reach}'`).join(', '));
const markList = sql.raw(CREDENTIAL_MARKS.map((mark) => `'${mark}'`).join(', '));

/**
 * One program: a per-user API key, with what its owner set for it.
 *
 * A key with no row (one made through Better Auth's own routes) runs at the
 * lowest level, untrusted, with its own conversations only. Every key that
 * existed when this table was made got a row with `reach = 'all'` and
 * `carried_over = 1`, so a script that already ran keeps reaching the chats it
 * reached; the owner is told until each one is set (spec §8.5).
 */
export const programCallers = sqliteTable(
  'program_callers',
  {
    /** The `apikey` row's id. */
    keyId: text('key_id')
      .primaryKey()
      .references(() => apikey.id, { onDelete: 'cascade' }),
    /**
     * JSON `TurnPermissionLevel` (`asks`, `reach`) its owner set, or null for
     * the lowest level, `{ asks: 'always', reach: 'read' }`.
     */
    levelJson: text('level_json'),
    /** Whether its words count as the owner's own. Off unless the owner turned it on. */
    wordsTrusted: integer('words_trusted', { mode: 'boolean' }).notNull().default(false),
    /** What it may read; see {@link PROGRAM_REACHES}. */
    reach: text('reach', { enum: PROGRAM_REACHES }).notNull().default('own'),
    /**
     * Set only on the rows the upgrade wrote: `all` reach was kept for it, not
     * chosen. Cleared when the owner sets its reach.
     */
    carriedOver: integer('carried_over', { mode: 'boolean' }).notNull().default(false),
    /** The owner account that last changed it; null for a row the upgrade wrote. */
    setBy: text('set_by'),
    /** When it last changed. ISO 8601 UTC. */
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    check('program_callers_reach', sql`${table.reach} IN (${reachList})`),
    check('program_callers_words_trusted', sql`${table.wordsTrusted} IN (0, 1)`),
    check('program_callers_carried_over', sql`${table.carriedOver} IN (0, 1)`),
    check(
      'program_callers_level_json',
      sql`${table.levelJson} IS NULL OR json_valid(${table.levelJson})`
    ),
    // Only the upgrade carries a key over, and it carries it over with `all`.
    check(
      'program_callers_carried_over_all',
      sql`${table.carriedOver} = 0 OR ${table.reach} = 'all'`
    ),
  ]
);

/**
 * A mark on one key that changes what kind of caller it is. Today one mark,
 * `legacy-mcp`: the key `seedLegacyMcpApiKey` made from the old
 * `config.mcp.apiKey`, a peer in every posture (spec §6.2).
 */
export const credentialMarks = sqliteTable(
  'credential_marks',
  {
    /** The `apikey` row's id. */
    keyId: text('key_id')
      .primaryKey()
      .references(() => apikey.id, { onDelete: 'cascade' }),
    /** See {@link CREDENTIAL_MARKS}. */
    mark: text('mark', { enum: CREDENTIAL_MARKS }).notNull(),
  },
  (table) => [check('credential_marks_mark', sql`${table.mark} IN (${markList})`)]
);
