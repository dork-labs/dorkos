/**
 * Words a room turn took only from its own room (spec `fewer-asks` §8.2.1, the same-room reply
 * rule Security and the PM approved on the #5995 re-land): a stranger @mentions an agent in a
 * community room, and the agent's reply into that same room posts without a card.
 *
 * The room runner, server-side, decides as it launches a room turn whether every outside word the
 * turn was shown is a word posted in that room by its own authors, with no post that carried a mark
 * from somewhere else ({@link noteRoomOwnWords}). The level seam takes that verdict once, by the
 * room turn's own id, as the turn starts (`../carried-sources.ts`), and only then does the chat's
 * ever-read set name the room ({@link ownRoomSource}) instead of an unknown source. No
 * `MessageOpts` field carries it, so nothing a task, a tool, a route or a relay passes can claim it.
 *
 * The launch verdicts live in memory only: a restart forgets them, which reads as unknown and keeps
 * the card. What a chat took is saved ({@link keepOwnRoomRecord}), and so is each reply the rule
 * let through from a seat's own chat ({@link noteOwnRoomPost}).
 *
 * @module services/core/turn-power/mark-record/own-room-words
 */
import { eq, roomOwnReply, sessionOwnRoom, type Db } from '@dorkos/db';
import { logger } from '../../../../lib/logger.js';
import type { ReadMarkSource } from './mark-source.js';

/** How many verdicts are remembered; the oldest is forgotten first. */
const MEMORY = 10_000;

/** Room turn id → the room every outside word it was shown came from. */
const pending = new Map<string, string>();

/**
 * Note that every outside word a room turn about to start was shown was posted in this room by
 * its own authors, and no post it was shown carried a mark from anywhere else. Called by the room
 * runner alone, before the turn is handed over.
 *
 * @param turnId - The room turn's own id, which reaches the seam as `roomTurn.turnId`.
 * @param roomId - The room it runs in.
 */
export function noteRoomOwnWords(turnId: string, roomId: string): void {
  pending.delete(turnId);
  pending.set(turnId, roomId);
  while (pending.size > MEMORY) pending.delete(pending.keys().next().value!);
}

/**
 * Take the verdict a room turn's start was launched with, once. The room it names, or `undefined`
 * when the runner found none, or it was already taken.
 *
 * @param turnId - The room turn's own id.
 */
export function takeRoomOwnWords(turnId: string | undefined): string | undefined {
  if (turnId === undefined) return undefined;
  const roomId = pending.get(turnId);
  pending.delete(turnId);
  return roomId;
}

/**
 * The source a chat records for words posted in one room by its own authors. A read of room
 * messages through a tool names no room, so it never passes for this one.
 *
 * @param roomId - The room.
 */
export function ownRoomSource(roomId: string): ReadMarkSource {
  return { kind: 'room', roomId };
}

/**
 * Whether a source is words posted in this room, and nothing else.
 *
 * @param source - The source.
 * @param roomId - The room.
 */
export function isOwnRoomSource(source: ReadMarkSource, roomId: string): boolean {
  return source.kind === 'room' && source.roomId === roomId;
}

// ── What survives a restart ─────────────────────────────────────────────────────────────────
//
// A chat's ever-read set lives in memory, and a chat that ran before this process opens it as
// unknown, which keeps the card. So a community room seat whose every outside word so far was
// its own room's would card its first reply after a restart. `session_own_room` keeps that one
// fact: the room, while it is still true; `NULL` once the chat took any other words, for good;
// no row when nothing was recorded. Fails closed: a row that cannot be read reads as none.

/** A chat's saved record: its one room, `null` once it took other words, or `'none'`. */
type OwnRoomRow = string | null | 'none';

let db: Db | undefined;

/** What this process last wrote or read per chat (first id). */
const rows = new Map<string, OwnRoomRow>();

/**
 * Hand over (or clear) the database the record is saved in. Forgets what this process
 * remembered, as a restart does.
 *
 * @param handle - The consolidated database; `undefined` clears it.
 */
export function setOwnRoomDb(handle: Db | undefined): void {
  db = handle;
  rows.clear();
  ownPosts.clear();
}

/**
 * A chat's saved record; `'none'` when there is none or no database. A record that cannot be read
 * reads as `null`, the final answer: it never lets the room through, and nothing writes a room
 * over it.
 */
function rowOf(chat: string): OwnRoomRow {
  const known = rows.get(chat);
  if (known !== undefined) return known;
  if (!db) return 'none';
  try {
    const row = db
      .select({ roomId: sessionOwnRoom.roomId })
      .from(sessionOwnRoom)
      .where(eq(sessionOwnRoom.sessionId, chat))
      .get();
    const value: OwnRoomRow = row === undefined ? 'none' : row.roomId;
    remember(chat, value);
    return value;
  } catch (err) {
    logger.warn('[own-room-words] could not read whether a chat took only its room’s words', {
      sessionId: chat,
      err: err instanceof Error ? err.message : String(err),
    });
    remember(chat, null);
    return null;
  }
}

/** Remember a chat's record, newest last, dropping the oldest past {@link MEMORY}. */
function remember(chat: string, value: OwnRoomRow): void {
  rows.delete(chat);
  rows.set(chat, value);
  while (rows.size > MEMORY) rows.delete(rows.keys().next().value!);
}

/** Save a chat's record. A failed write that would have cleared it deletes the row instead. */
function save(chat: string, roomId: string | null): void {
  remember(chat, roomId);
  if (!db) return;
  try {
    db.insert(sessionOwnRoom)
      .values({ sessionId: chat, roomId, notedAt: new Date().toISOString() })
      .onConflictDoUpdate({ target: sessionOwnRoom.sessionId, set: { roomId } })
      .run();
  } catch (err) {
    logger.warn('[own-room-words] could not save whether a chat took only its room’s words', {
      sessionId: chat,
      err: err instanceof Error ? err.message : String(err),
    });
    // No row reads as unknown after a restart, which keeps the card too.
    if (roomId === null) {
      try {
        db.delete(sessionOwnRoom).where(eq(sessionOwnRoom.sessionId, chat)).run();
      } catch {
        // Memory still holds `null`, so this process stays strict.
      }
    }
  }
}

/**
 * Keep a chat's saved record in step with its ever-read set, each time the set gains a source
 * (`live-outsider-turns.ts`): the room while every source is that one room's own words, and
 * `null` for good the moment any other source joins. A set that holds anything else from the
 * start never gets a row.
 *
 * @param chat - The chat, by its first id.
 * @param sources - Its whole ever-read set, after the change.
 */
export function keepOwnRoomRecord(chat: string, sources: readonly ReadMarkSource[]): void {
  const first = sources[0];
  const only =
    first?.kind === 'room' &&
    first.roomId !== undefined &&
    sources.every((s) => isOwnRoomSource(s, first.roomId!))
      ? first.roomId
      : undefined;
  const row = rowOf(chat);
  if (only !== undefined) {
    if (row === 'none') save(chat, only);
    else if (row !== only) save(chat, null);
    return;
  }
  if (row !== 'none' && row !== null) save(chat, null);
}

/**
 * The room a chat that ran before this process took only the words of, from its saved record, or
 * `undefined`: what its ever-read set opens with instead of an unknown source.
 *
 * @param chat - The chat, by its first id.
 */
export function savedOwnRoom(chat: string): string | undefined {
  const row = rowOf(chat);
  return row === 'none' || row === null ? undefined : row;
}

// ── The seat's own replies ──────────────────────────────────────────────────────────────────
//
// A seat's earlier reply carries its chat's outsider mark, so the next turn shown it would read a
// second source and card every reply after the first. The runner skips it only when it is on
// record here: the rule let it through from that same seat chat, which judged the chat's every
// source to be this room's. A post the agent made from another chat under the seat's name, or
// one that was carded, never gets a row. Fails closed: a row that cannot be read is not there.

/** Post → the room and seat chat the rule let it through for, as this process wrote or read it. */
const ownPosts = new Map<string, { roomId: string; sessionId: string } | null>();

/**
 * Keep a reply the same-room rule let through from the seat chat the post names as its own.
 *
 * @param entryId - The post.
 * @param roomId - Its room.
 * @param sessionId - The seat chat that made the call.
 */
export function noteOwnRoomPost(entryId: string, roomId: string, sessionId: string): void {
  rememberPost(entryId, { roomId, sessionId });
  if (!db) return;
  try {
    db.insert(roomOwnReply)
      .values({ entryId, roomId, sessionId, notedAt: new Date().toISOString() })
      .onConflictDoNothing()
      .run();
  } catch (err) {
    // Kept in memory; after a restart the post reads as a second source, which keeps the card.
    logger.warn('[own-room-words] could not save a same-room reply', {
      entryId,
      err: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * Whether a post is a reply the same-room rule let through from this seat chat into this room.
 *
 * @param entryId - The post.
 * @param roomId - The room the turn runs in.
 * @param sessionId - The seat chat taking the turn.
 */
export function isOwnRoomPost(entryId: string, roomId: string, sessionId: string): boolean {
  let known = ownPosts.get(entryId);
  if (known === undefined) {
    known = null;
    try {
      const row = db
        ?.select({ roomId: roomOwnReply.roomId, sessionId: roomOwnReply.sessionId })
        .from(roomOwnReply)
        .where(eq(roomOwnReply.entryId, entryId))
        .get();
      if (row !== undefined) known = row;
    } catch (err) {
      logger.warn('[own-room-words] could not read a same-room reply', {
        entryId,
        err: err instanceof Error ? err.message : String(err),
      });
    }
    rememberPost(entryId, known);
  }
  return known !== null && known.roomId === roomId && known.sessionId === sessionId;
}

/** Remember a post's record, newest last, dropping the oldest past {@link MEMORY}. */
function rememberPost(entryId: string, value: { roomId: string; sessionId: string } | null): void {
  ownPosts.delete(entryId);
  ownPosts.set(entryId, value);
  while (ownPosts.size > MEMORY) ownPosts.delete(ownPosts.keys().next().value!);
}

/**
 * Forget every verdict and every remembered record.
 *
 * @internal Exported for testing only — the record outlives one test.
 */
export function resetOwnRoomWords(): void {
  pending.clear();
  rows.clear();
  ownPosts.clear();
}

/** A runtime's read of one of a room's files, by the real path it named. */
type RoomFileRead = Extract<ReadMarkSource, { kind: 'file-place' }> & {
  readonly place: 'room-attachments';
  readonly path: string;
};

/** A read of a room's file tied to its post: what it passes on, and a check for after the read. */
interface RoomFileTie {
  /** The post's sources, with how the reader notes each: an empty list for a clean post. */
  readonly sources: readonly { source: ReadMarkSource; carried: boolean | 'recorded' }[];
  /** What the post kept of its writer chats' saved records, for the reader's own. */
  readonly saved: readonly ReadMarkSource[];
  /** Whether the file is still the bytes that were judged; asked once the read is done. */
  readonly unchanged: () => boolean;
}

/**
 * Ties a read of a room's file to its post, or `undefined` when the read cannot be tied to a post
 * whose bytes it still is. The rooms domain answers it (`rooms/attachments/attachment-read-sources.ts`),
 * set at boot.
 */
export type RoomAttachmentReadSources = (read: RoomFileRead) => RoomFileTie | undefined;

let roomFiles: RoomAttachmentReadSources | undefined;

/**
 * Set how a room's file is tied to its post, once at boot.
 *
 * @param next - The rooms domain's answer, or `undefined` to tie none.
 */
export function setRoomAttachmentReadSources(next: RoomAttachmentReadSources | undefined): void {
  roomFiles = next;
}

/** A source passed on, never itself a read of a file that a later ask could tie again. */
function asPassedOn(source: ReadMarkSource): ReadMarkSource {
  if (source.kind !== 'file-place' || source.place !== 'room-attachments') return source;
  const { path: _path, ...rest } = source;
  return rest;
}

/**
 * What a runtime's own read stands for (spec `fewer-asks` §8.2.1, "a room attachment carries its
 * room's sources"): itself, or, for a read of a room's file that is provably the posted bytes, the
 * sources of the post it came with and a check the caller must make once the read is done
 * (`unchanged`), marking the read itself when it fails. A caller that cannot check after the read
 * marks the read itself instead. Only a runtime's own read is asked: a source carried from another
 * chat, a post or a stored row never is, so a file read once and changed since is never re-judged
 * by its bytes now. Anything the answer cannot settle keeps `room-attachments`, which no trusted
 * entry covers, so it marks as before; each source passed on is then judged like any read.
 *
 * @param source - What the read read.
 */
export function roomFileReadSources(source: ReadMarkSource): {
  sources: readonly ReadMarkSource[];
  /** The sources the reader's saved record speaks for (`carriedWithRecord`). */
  recorded?: ReadonlySet<ReadMarkSource>;
  /** What to add to the reader's saved record. */
  saved?: readonly ReadMarkSource[];
  unchanged?: () => boolean;
} {
  if (source.kind !== 'file-place' || source.place !== 'room-attachments')
    return { sources: [source] };
  if (typeof source.path !== 'string' || !roomFiles) return { sources: [source] };
  try {
    const tie = roomFiles(source as RoomFileRead);
    if (tie === undefined) return { sources: [source] };
    const passed = tie.sources.map((one) => ({ ...one, source: asPassedOn(one.source) }));
    return {
      sources: passed.map((one) => one.source),
      recorded: new Set(passed.filter((one) => one.carried === 'recorded').map((o) => o.source)),
      saved: tie.saved,
      unchanged: tie.unchanged,
    };
  } catch {
    return { sources: [source] };
  }
}
