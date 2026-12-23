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

/**
 * Room posts the same-room reply rule let through from a room seat's own chat (spec `fewer-asks`
 * §8.2.1). The seat's next turn reads its own earlier post as that room's words only when the post
 * has a row here: the rule judged the chat's every source to be that room's when it posted. A post
 * the agent made from any other chat, or one the rule did not let through, has no row and still
 * counts as a second source. Written only by `own-room-words.ts`; a lost write keeps the card.
 */
export const roomOwnReply = sqliteTable('room_own_reply', {
  /** The post. */
  entryId: text('entry_id').primaryKey(),
  /** The room it was posted in. */
  roomId: text('room_id').notNull(),
  /** The seat chat that made the call and that the post names as its own. */
  sessionId: text('session_id').notNull(),
  /** When the row was written (ISO 8601). */
  notedAt: text('noted_at').notNull(),
});
