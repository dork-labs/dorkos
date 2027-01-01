/**
 * Carrying a session's marks to the fresh session that replaces it, for a room
 * seat moved to another account or restarted after its transcript expired.
 *
 * Marks are keyed by session id (`turn-levels.ts`), so a fresh id starts
 * unmarked. Marks only add up here: nothing is taken from either session.
 *
 * @module services/core/turn-power/seat-marks
 */
import type { DbTransaction } from '@dorkos/db';
import { aliasRoomTurnWords, forgetRoomTurnWords } from './outside-words.js';
import { carryTurnLevel } from './turn-levels.js';
import { chatHoldsOutsideText } from './chat-outside-words.js';
import {
  chatRanBefore,
  movedChatRecord,
  primaryOf,
  writeCopiedChatRecord,
  writeMovedChatHold,
} from './continuation-hold.js';
import { addEverSources, carriedWithRecord, noteTrustedRead } from './live-outsider-turns.js';
import { renameEverOutside } from './mark-record/ever-outside.js';
import { UNKNOWN_READ_SOURCE } from './mark-record/mark-source.js';
import { carrySwitchRead } from './mark-record/switch-reads.js';
import { carryEverSources, carryReadHistory, chatEverSources } from './turn-start-marks.js';

// The saved half of a seat's move, beside the marks in memory below.
export { writeMovedSeatRecord } from './continuation-hold.js';

/**
 * Give `to` every mark `from` carries: its recorded level, merged stricter, and every source
 * `from` ever took outside words from (spec `fewer-asks` §8.2.1). The fresh session is seeded
 * with what the old one said, so a page the old one read is in front of it too, even after a
 * clean turn cleared the old one's level. An old session whose sources were not recorded gives
 * an unknown one.
 *
 * @param from - The session being replaced.
 * @param to - The fresh session replacing it.
 */
export function carrySessionMarks(from: string, to: string): void {
  carryTurnLevel(from, to);
  carryEverSources(from, to);
}

/**
 * {@link carrySessionMarks} for a fresh session that starts with a summary of the old one, so with
 * its words: it keeps that the old one read text from outside, past its own clean turns, as the
 * old one does.
 *
 * @param from - The session being continued.
 * @param to - The fresh session that continues it.
 */
export function carrySummaryMarks(from: string, to: string): void {
  // Before the turn level: an outside mark it carries adds a source, and would open the set.
  carryReadHistory(from, to);
  carrySessionMarks(from, to);
}

/**
 * Give an id a chat gained on another computer everything the chat's history says it read, as it
 * is: nothing for a chat that read nothing, and unknown where the chat's own is not known. What
 * holds its turns now is carried apart (`startup/computers/renames/`).
 *
 * @param from - The id it went by.
 * @param to - The id it goes by now.
 */
export function carryRenamedHistory(from: string, to: string): void {
  // Before the sources, which would open a set that was never recorded.
  const hadSet = chatEverSources(to) !== undefined;
  carryReadHistory(from, to);
  const sources = chatEverSources(from);
  const target = primaryOf(to);
  if (sources !== undefined) addEverSources(target, sources, carriedWithRecord);
  // A set the new id has of its own does not say what the old one read before it was kept.
  else if (hadSet && chatRanBefore(from)) addEverSources(target, [UNKNOWN_READ_SOURCE]);
  renameEverOutside(from, to);
  carrySwitchRead(primaryOf(from), target);
  aliasRoomTurnWords(from, to);
}

/**
 * Copy marks to a newly minted account move, whose first turn starts with a summary. Only after conclusively discarding
 * that unstarted destination may the owner release its durable outside-words note.
 */
export function carryAccountMoveMarks(from: string, to: string): () => void {
  carrySummaryMarks(from, to);
  return () => forgetRoomTurnWords(to);
}

/**
 * Give a chat that continues another on another runtime (ADR 261130-135004) every mark the old one
 * carries, and write its saved hold and outside record to match, so a restart keeps them. Called
 * inside the transaction that writes the move's link: if the hold cannot be written, it throws and
 * nothing of the move is kept.
 *
 * @param tx - The move's transaction.
 * @param from - The chat it continues.
 * @param to - The new chat.
 */
export function carryMovedChatMarks(tx: DbTransaction, from: string, to: string): void {
  carrySummaryMarks(from, to);
  writeMovedChatHold(tx, from, to, chatHoldsOutsideText(from));
}

/**
 * Prepare to give a copy of a chat every record and mark the chat has: read once now, so a chat
 * whose records cannot be read is not copied, and again as the copy is given them.
 *
 * @param from - The chat about to be copied.
 * @returns Gives the copy, by its id, the marks and the saved records in one step. It throws when
 *   they cannot be saved; the copy then counts as one that read outside text.
 * @throws When the chat's records cannot be read.
 */
export function recordsForCopy(from: string): (copyId: string) => void {
  movedChatRecord(from);
  return (copyId) => {
    carrySummaryMarks(from, copyId);
    try {
      writeCopiedChatRecord(from, copyId);
    } catch (err) {
      noteTrustedRead(copyId, UNKNOWN_READ_SOURCE, true);
      throw err;
    }
  };
}
