import { sql } from 'drizzle-orm';
import { check, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

/**
 * Who started the chain each chat's latest turn belongs to, and what is known of the turns before
 * it, so a restart keeps both. `unknown` is the answer for a chat with no row, and for a row that
 * cannot be read.
 *
 * Its own table, as `session_switch_reads`: writing it must never create a chat's metadata row,
 * which other checks read as "this chat is known".
 */
export const sessionChainOrigins = sqliteTable(
  'session_chain_origins',
  {
    /** The chat, once per id it answers to. */
    sessionId: text('session_id').primaryKey(),
    /** Who started the chain its latest turn belongs to. */
    origin: text('origin', { enum: ['team', 'stranger', 'unknown'] }).notNull(),
    /** Whether a stranger's turn ever ran in it. Never cleared. */
    strangerRan: integer('stranger_ran', { mode: 'boolean' }).notNull().default(false),
    /**
     * What is known of everything the chat ran:
     *
     * - `born`: recorded since its first turn.
     * - `carried`: starts from the words of another chat that is accounted for; settled at its own
     *   first turn.
     * - `inferred`: a room seat from before this table whose room's records showed only the team.
     * - `older`: a room seat from before this table, not looked at yet.
     * - `unproven`: neither. Settled: nothing raises it.
     */
    history: text('history', {
      enum: ['born', 'carried', 'inferred', 'older', 'unproven'],
    }).notNull(),
    /** When it was last written (ISO 8601). */
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    check('session_chain_origins_origin', sql`${table.origin} IN ('team', 'stranger', 'unknown')`),
    check(
      'session_chain_origins_history',
      sql`${table.history} IN ('born', 'carried', 'inferred', 'older', 'unproven')`
    ),
  ]
);

/** A row of {@link sessionChainOrigins}. */
export type SessionChainOriginRow = typeof sessionChainOrigins.$inferSelect;
