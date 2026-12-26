/**
 * Whether a chat's latest turn read words from outside the team (DOR-3440): a room turn that
 * answered or was shown a stranger's words, or a turn another chat's outside words reached
 * (DOR-4029). A stamp on what the turn saves, kept apart from the marks on purpose: it lowers
 * nothing.
 *
 * Saved with the chat (`session_outside_words`, DOR-4148), so a restart cannot clear it: a
 * spin-off a stranger’s words reached reads as noted after a restart as well as before it. Memory
 * keeps what this process last wrote or read, so an unchanged note writes nothing and a read hits
 * the database once per chat: this module is the table's only writer, so what it remembers stays
 * true. A record that cannot be read may say noted, so it is.
 *
 * @module services/core/turn-power/outside-words
 */
import { eq, sessionOutsideWords, type Db } from '@dorkos/db';
import { logger } from '../../../lib/logger.js';
import { chatMarkRose, lateMarksOf, marksRose } from './running-turn-marks.js';
import { recordTurnMarked, rowSessionOf } from './mark-record/mark-record.js';
import { noteOwnRoomPost, ownRoomSource, setOwnRoomDb } from './mark-record/own-room-words.js';

// What a mark cost, on the record (spec `fewer-asks` §5.3): a gate that reads the note here
// writes its refusal through this.
export { recordMarkRefused } from './mark-record/mark-outcomes.js';

/** How many chats are remembered, oldest dropped first (as `turn-levels.ts`). */
const MEMORY = 10_000;

let db: Db | undefined;

/** What this process last wrote or read per chat id: noted, or not. */
const chats = new Map<string, boolean>();

/** Chat ids whose last save failed, so the next note on them saves again. */
const unsaved = new Set<string>();

/** Remember a chat's note, newest last, dropping the oldest past {@link MEMORY}. */
function remember(sessionId: string, noted: boolean): void {
  chats.delete(sessionId);
  chats.set(sessionId, noted);
  if (chats.size > MEMORY) chats.delete(chats.keys().next().value!);
}

/**
 * Hand over (or clear) the database the note is saved in. Forgets what this process remembered,
 * as a restart does.
 *
 * @param handle - The consolidated database; `undefined` clears it.
 */
export function setOutsideWordsDb(handle: Db | undefined): void {
  db = handle;
  chats.clear();
  unsaved.clear();
  // Whether a room seat took only its own room's words is saved beside the note (§8.2.1).
  setOwnRoomDb(handle);
}

/** Whether the note's database is wired, so a failed read is a failure and not early boot. */
export function outsideWordsDbReady(): boolean {
  return db !== undefined;
}

/**
 * Save the note, or its absence. Never throws: a failed write leaves the last saved answer, and
 * the chat is kept as unsaved so its next note tries again.
 */
function save(sessionId: string, noted: boolean): void {
  if (!db) return;
  unsaved.delete(sessionId);
  try {
    if (noted) {
      db.insert(sessionOutsideWords)
        .values({ sessionId, notedAt: new Date().toISOString() })
        .onConflictDoNothing({ target: sessionOutsideWords.sessionId })
        .run();
    } else {
      db.delete(sessionOutsideWords).where(eq(sessionOutsideWords.sessionId, sessionId)).run();
    }
  } catch (err) {
    unsaved.add(sessionId);
    if (unsaved.size > MEMORY) unsaved.delete(unsaved.values().next().value!);
    logger.warn('[outside-words] could not save the outside-words note', {
      sessionId,
      err: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * Note what a room turn answers, on every turn, so the chat's next turn starts clean. A note that
 * landed after the chat's last turn let go is the next turn's, so it stays until that one holds it.
 *
 * @param sessionId - The chat.
 * @param outside - Whether any message it answers came from outside this machine.
 */
export function noteRoomTurnWords(sessionId: string, outside: boolean): void {
  if (!outside && lateMarksOf(sessionId)?.note === true) return;
  keepNote(sessionId, outside);
  if (outside) chatMarkRose(sessionId, { note: true });
}

/** Save and remember a chat's note, when either would change. */
function keepNote(sessionId: string, noted: boolean): void {
  if (chats.get(sessionId) !== noted || unsaved.has(sessionId)) save(sessionId, noted);
  remember(sessionId, noted);
}

/**
 * Drop a chat's note, saved or not: for an id minted for a launch that never started, which
 * nothing will read again.
 *
 * @param sessionId - The id the launch was minted under.
 */
export function forgetRoomTurnWords(sessionId: string): void {
  chats.delete(sessionId);
  save(sessionId, false);
  unsaved.delete(sessionId);
}

/**
 * Carry a chat's outside words to the id its session goes by next: a runtime renaming a first
 * turn's session, or a room seat moving to a fresh one (Security M1 on #3576). Only ever adds,
 * and reads the saved note, so a seat moved after a restart keeps it too.
 *
 * @param from - The id the turn was noted under.
 * @param to - The id the session is known by now.
 */
export function aliasRoomTurnWords(from: string, to: string): void {
  if (from !== to) aliasListener?.(from, to);
  if (from === to || !roomTurnReadOutsideWords(from)) return;
  // The same words under another id, not new ones.
  keepNote(to, true);
  marksRose();
}

/** Told every rename the note follows, so other per-chat records follow it too. */
let aliasListener: ((from: string, to: string) => void) | undefined;

/**
 * Hand over (or clear) what is told each rename {@link aliasRoomTurnWords} follows: a chat a
 * person cleared of its launcher's mark keeps that under its new id (`chat-outside-words.ts`).
 * Never throws to the rename: a listener that fails is the listener's to make safe.
 *
 * @param next - Told each rename, `from` then `to`.
 */
export function setChatAliasListener(next: ((from: string, to: string) => void) | undefined): void {
  aliasListener = next;
}

/**
 * Whether this chat's latest turn read outside words, or `'unreadable'` when its saved note could
 * not be read. `false` with no database and nothing noted in this process. A caller that compares
 * two chats reads this, so a chat it cannot read never passes for clean.
 *
 * @param sessionId - The chat.
 */
export function readRoomTurnWords(sessionId: string): boolean | 'unreadable' {
  const known = chats.get(sessionId);
  if (known !== undefined) return known;
  if (!db) return false;
  try {
    const noted =
      db
        .select({ id: sessionOutsideWords.sessionId })
        .from(sessionOutsideWords)
        .where(eq(sessionOutsideWords.sessionId, sessionId))
        .get() !== undefined;
    remember(sessionId, noted);
    return noted;
  } catch (err) {
    logger.warn('[outside-words] could not read the outside-words note; reading it as noted', {
      sessionId,
      err: err instanceof Error ? err.message : String(err),
    });
    return 'unreadable';
  }
}

/**
 * Whether this chat's latest room turn answered someone from outside this machine. `false` with no
 * database and nothing noted in this process; `true` when the saved note cannot be read.
 *
 * @param sessionId - The chat.
 */
export function roomTurnReadOutsideWords(sessionId: string): boolean {
  return readRoomTurnWords(sessionId) !== false;
}

/** Room posts an agent wrote from a chat that had read outside words, newest kept. */
const posts = new Set<string>();

/**
 * Keep a room post's outside words with it when its writer's chat had read some (DOR-4023): marks
 * spread through agent hops, so the turn the post wakes counts them as its own. Called as the post
 * is written, before anything it triggers is dispatched. Kept in memory here; the post's own row
 * keeps the outsider mark for it across a restart (`room-entry-writer.ts`, DOR-4587).
 *
 * @param entryId - The post.
 * @param writers - The chats that wrote or vouch for it.
 * @param readOutside - Whether a writer's chat read outside words; the room-turn note alone by
 *   default. The rooms layer passes `chatReadOutsideWords`, which also counts a chat a stranger
 *   started, such as a Telegram chat (DOR-4029).
 * @param post - The post's room, the chat it names as its own (`RoomEntry.sessionId`), and the yes
 *   the same-room reply rule gave the call that wrote it, if any.
 */
export function carryRoomPostWords(
  entryId: string,
  writers: readonly (string | null | undefined)[],
  readOutside: (sessionId: string) => boolean = roomTurnReadOutsideWords,
  post?: {
    roomId: string;
    sessionId?: string | null | undefined;
    letThrough?: { sessionId: string; agentPath: string | undefined; roomId: string };
  }
): void {
  // A reply the same-room rule let through goes on the record now that it landed (§8.2.1): the
  // yes given to the very call that wrote this post, for this room and the chat that made it.
  const reply = post?.letThrough;
  if (post && reply && reply.roomId === post.roomId && reply.sessionId === writers[0]) {
    const source = ownRoomSource(reply.roomId);
    recordTurnMarked(rowSessionOf(reply.sessionId), reply.agentPath, source, 'own-room-reply');
    // Only a post the seat chat itself made is that chat's own room words on its next turn.
    if (reply.sessionId === post.sessionId) noteOwnRoomPost(entryId, reply.roomId, reply.sessionId);
  }
  if (!writers.some((sessionId) => typeof sessionId === 'string' && readOutside(sessionId))) return;
  posts.add(entryId);
  if (posts.size > MEMORY) posts.delete(posts.values().next().value!);
}

/**
 * Whether a room post carries outside words its writer's chat had read.
 *
 * @param entryId - The post.
 */
export function roomPostCarriesOutsideWords(entryId: string): boolean {
  return posts.has(entryId);
}
