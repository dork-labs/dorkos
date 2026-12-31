import { sqliteTable, text } from 'drizzle-orm/sqlite-core';

/**
 * Every place a chat ever took words from outside the team, saved so a restart does not lose it.
 * Unlike `session_outside_words`, which holds the latest turn's answer, a row here is never
 * cleared: a later clean turn does not take the words out of the chat. No row: nothing recorded.
 * Written only by `services/core/turn-power/mark-record/ever-outside.ts`.
 *
 * Its own table, not a `session_metadata` column, for the reason `session_outside_words` gives:
 * writing it must never create a chat's metadata row.
 */
export const sessionEverOutside = sqliteTable('session_ever_outside', {
  /** An id the chat answers to; a renamed chat has a row under each. */
  sessionId: text('session_id').primaryKey(),
  /** The distinct sources, as a JSON list: which places, never what was read there. */
  sources: text('sources').notNull(),
  /** When the row was last written (ISO 8601). */
  notedAt: text('noted_at').notNull(),
});

/** A row of {@link sessionEverOutside}. */
export type SessionEverOutsideRow = typeof sessionEverOutside.$inferSelect;
