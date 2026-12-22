import { sqliteTable, text } from 'drizzle-orm/sqlite-core';

/**
 * Chats whose every outside word so far was posted in one room by that room's own authors (spec
 * `fewer-asks` §8.2.1, the same-room reply rule), saved so a restart does not turn a community
 * room seat's next reply into a card. `room_id` names the room; `NULL` means the chat has since
 * taken words from anywhere else, which never becomes clean again. No row: nothing recorded,
 * which keeps the card. Written only by `services/core/turn-power/mark-record/own-room-words.ts`.
 *
 * Its own table, not a `session_metadata` column, for the reason `session_outside_words` gives:
 * writing it must never create a chat's metadata row.
 */
export const sessionOwnRoom = sqliteTable('session_own_room', {
  /** The chat, by its first id. */
  sessionId: text('session_id').primaryKey(),
  /** The one room whose words the chat took, or `NULL` once it took any other words. */
  roomId: text('room_id'),
  /** When the row was last written (ISO 8601). */
  notedAt: text('noted_at').notNull(),
});

/** A row of {@link sessionOwnRoom}. */
export type SessionOwnRoomRow = typeof sessionOwnRoom.$inferSelect;
