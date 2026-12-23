import { sqliteTable, text } from 'drizzle-orm/sqlite-core';

/**
 * The chats whose current read record holds outside text the "Outside text" switch let through
 * at Record only or Off (spec `fewer-asks` §7.1): such a turn holds nothing, but the checks the
 * switch never lifts still count it, and at Record only what it sends on carries it. Saved so a
 * restart cannot make such a chat read as clean. A row means noted; the owner's own clean turn
 * deletes it, as it ends the read record.
 *
 * Its own table, as `session_outside_words`: writing it must never create a chat's metadata row,
 * which other checks read as "this chat is known", nor set the chat's hold, which would mark the
 * turns that pick it up.
 */
export const sessionSwitchReads = sqliteTable('session_switch_reads', {
  /** The chat's first id, as the read record keeps it. */
  sessionId: text('session_id').primaryKey(),
  /** The agent's home, as the read record keys it; NULL when none resolved, which counts for every agent. */
  agentPath: text('agent_path'),
  /** The strictest stop that let a read through: `record-only` (still carries) or `off`. */
  stop: text('stop', { enum: ['record-only', 'off'] }).notNull(),
  /** When it was first noted (ISO 8601). */
  notedAt: text('noted_at').notNull(),
});

/** A row of {@link sessionSwitchReads}. */
export type SessionSwitchReadsRow = typeof sessionSwitchReads.$inferSelect;
