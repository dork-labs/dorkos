/**
 * Room posts' writer sources on disk (spec `fewer-asks` §8.2.1): the `room_entries.writer_sources`
 * column behind `chain-origin.ts`'s {@link PostSourcesStore}, so a reader of a post still gets the
 * sources of the chats that wrote it after a restart. The writer fills the column in the insert's
 * own transaction (`post-row-facts.ts`); this only reads it.
 *
 * @module server/services/rooms/limits/post-sources-store
 */
import { and, eq } from 'drizzle-orm';
import { roomEntries, type Db } from '@dorkos/db';
import type { PostSourcesStore } from './chain-origin.js';

/**
 * The store over one database's `room_entries`.
 *
 * @param db - The database the room store writes.
 */
export function createPostSourcesStore(db: Db): PostSourcesStore {
  return {
    read(roomId, entryId) {
      const row = db
        .select({ writerSources: roomEntries.writerSources })
        .from(roomEntries)
        .where(and(eq(roomEntries.roomId, roomId), eq(roomEntries.id, entryId)))
        .get();
      return row?.writerSources ?? null;
    },
  };
}
