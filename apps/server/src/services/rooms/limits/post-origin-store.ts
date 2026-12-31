/**
 * Room posts' saved origins on disk: `room_entries.chain_origin`, and what the rows of older posts
 * show, behind `post-origins.ts`'s {@link PostOriginStore}. The writer fills the column in the
 * insert's own transaction (`messages/room-entry-writer.ts`); this only reads.
 *
 * @module server/services/rooms/limits/post-origin-store
 */
import { and, eq, inArray, isNotNull, ne, or, sql } from 'drizzle-orm';
import { authors, chatMessages, roomEntries, roomEntryReactions, type Db } from '@dorkos/db';
import type { PostOriginStore } from './post-origins.js';

/**
 * The store over one database's `room_entries`.
 *
 * @param db - The database the room store writes.
 */
export function createPostOriginStore(db: Db): PostOriginStore {
  return {
    originsOf(roomId, entryIds) {
      const rows = db
        .select({ id: roomEntries.id, origin: roomEntries.chainOrigin })
        .from(roomEntries)
        .where(
          and(
            eq(roomEntries.roomId, roomId),
            inArray(roomEntries.id, [...new Set(entryIds)]),
            isNotNull(roomEntries.chainOrigin)
          )
        )
        .all();
      return new Map(rows.flatMap(({ id, origin }) => (origin ? [[id, origin] as const] : [])));
    },
    holdsOutsidePost(roomId) {
      const row = db
        .select({ id: roomEntries.id })
        .from(roomEntries)
        .leftJoin(authors, eq(authors.id, roomEntries.authorId))
        .where(
          and(
            eq(roomEntries.roomId, roomId),
            or(
              sql`${authors.id} IS NULL`,
              eq(roomEntries.heldToDefault, true),
              eq(roomEntries.chainOrigin, 'stranger'),
              sql`json_extract(${roomEntries.body}, '$.via') IS NOT NULL`,
              // An agent's mark says it read outside text; a person's says who wrote the words.
              sql`${authors.kind} = 'human' AND json_extract(${roomEntries.turnMarks}, '$.outsider') = 1`
            )
          )
        )
        .limit(1)
        .get();
      return row !== undefined;
    },
    reactorsIn(roomId) {
      return db
        .selectDistinct({ id: roomEntryReactions.authorId })
        .from(roomEntryReactions)
        .where(eq(roomEntryReactions.roomId, roomId))
        .all()
        .map((row) => row.id);
    },
    sendersTo(sessionId) {
      return db
        .selectDistinct({ agentId: chatMessages.fromAgentId })
        .from(chatMessages)
        .where(
          and(
            or(eq(chatMessages.toSessionId, sessionId), eq(chatMessages.seatSessionId, sessionId)),
            // A stop's line is for the chat's windows; its agent never reads it.
            ne(chatMessages.kind, 'stop')
          )
        )
        .all()
        .map((row) => row.agentId);
    },
  };
}
