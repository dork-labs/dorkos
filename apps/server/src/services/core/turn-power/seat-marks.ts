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
import { forgetRoomTurnWords } from './outside-words.js';
import { carryTurnLevel } from './turn-levels.js';
import { chatHoldsOutsideText } from './chat-outside-words.js';
import {
  chatHeldStrangerWords,
  chatLaunchedByBinding,
  lastTurnHeld,
  writeMovedChatHold,
} from './continuation-hold.js';
import { carryEverRead } from './live-outsider-turns.js';
import { carryEverSources } from './turn-start-marks.js';
import { primaryOf } from '../../session/resolution/session-key-registry.js';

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
  carryEverRead(primaryOf(from), primaryOf(to));
  carrySessionMarks(from, to);
}

/**
 * Whether a chat moved to another account starts held, so its first turn, which reads the old
 * chat's words in its seed, is marked, and a restart keeps it: the old chat's latest turn was
 * held, or a Telegram or Slack binding started it and a stranger spoke there. Read from the old
 * chat's row, and saved with the new one's.
 *
 * @param from - The chat being moved, by any id it answers to.
 */
export function movedChatStartsHeld(from: string): boolean {
  return lastTurnHeld(from) || (chatLaunchedByBinding(from) && chatHeldStrangerWords(from));
}

/**
 * Copy marks to a newly minted account move. Only after conclusively discarding
 * that unstarted destination may the owner release its durable outside-words note.
 */
export function carryAccountMoveMarks(from: string, to: string): () => void {
  carrySessionMarks(from, to);
  return () => forgetRoomTurnWords(to);
}

/**
 * Give a chat that continues another on another runtime (ADR 261130-135004) every mark the old one
 * carries, and write its saved hold to match, so a restart keeps the marks. Called inside the
 * transaction that writes the move's link: if the hold cannot be written, it throws and nothing
 * of the move is kept.
 *
 * @param tx - The move's transaction.
 * @param from - The chat it continues.
 * @param to - The new chat.
 */
export function carryMovedChatMarks(tx: DbTransaction, from: string, to: string): void {
  carrySummaryMarks(from, to);
  writeMovedChatHold(tx, from, to, chatHoldsOutsideText(from));
}
