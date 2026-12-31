/**
 * What a room post stores as `writer_sources` (spec `fewer-asks` §8.2.1), and as
 * `writer_ever_outside` beside it: where the words of the chats that wrote it came from, taken from
 * the server's own record of the verified chats that wrote it and never from anything a caller
 * says. The writer (`room-entry-writer.ts`) works both out before the insert and writes them in the
 * insert's own transaction; nothing else in the rooms domain sets either column.
 *
 * @module server/services/rooms/limits/writer-sources
 */
import type { ReadMarkSource } from '@dorkos/shared/computer-records';
import {
  STRANGER_WRITER_SOURCES,
  storedWriterSources,
} from '../../../lib/mark-sources/stored-mark-sources.js';

/** Who wrote a post, as far as its stored sources are concerned. */
export interface PostWriters {
  /** The verified chats that wrote it, the calling chat first. */
  carryWordsFrom?: readonly (string | null | undefined)[];
  /** DorkOS posted it as a hand-off's stand-in: another chat's words. */
  standIn: boolean;
  /** Its words came from outside the team: a stranger's message, or a mini app's page. */
  fromOutside: boolean;
}

/**
 * The post's `writer_sources`: the room's stranger source for outside words, every writer chat's
 * sources for a post a verified chat wrote, and `null` (a reader's unknown) for anything else: no
 * calling chat, or a hand-off's stand-in.
 *
 * @param writers - Who wrote it.
 * @param sourcesOf - Where a chat's words came from (`chatReadSources`).
 */
export function writerSourcesOf(
  writers: PostWriters,
  sourcesOf: (sessionId: string) => readonly ReadMarkSource[]
): string | null {
  if (writers.fromOutside) return STRANGER_WRITER_SOURCES;
  const caller = writers.carryWordsFrom?.[0];
  if (writers.standIn || typeof caller !== 'string' || caller === '') return null;
  return storedWriterSources(chatsOf(writers).flatMap(sourcesOf));
}

/** The verified chats that wrote a post. */
function chatsOf(writers: Pick<PostWriters, 'carryWordsFrom'>): string[] {
  return (writers.carryWordsFrom ?? []).filter(
    (id): id is string => typeof id === 'string' && id !== ''
  );
}

/**
 * The post's `writer_ever_outside`: what every writer chat's saved record passes on, a hand-off's
 * drafting chat included, or `null` when no verified chat wrote it.
 *
 * @param writers - Who wrote it.
 * @param recordOf - What a chat's saved record passes on (`recordToPassOn`).
 */
export function writerEverOutsideOf(
  writers: Pick<PostWriters, 'carryWordsFrom'>,
  recordOf: (sessionId: string) => readonly ReadMarkSource[]
): string | null {
  const chats = chatsOf(writers);
  return chats.length === 0 ? null : storedWriterSources(chats.flatMap(recordOf));
}
