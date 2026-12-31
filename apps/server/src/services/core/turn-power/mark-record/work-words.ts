/**
 * Where the words of a schedule or a to-do came from: what the chats that wrote it had on their
 * saved records (`ever-outside.ts`), kept until a chat reads it. The chat its turn runs in, and any
 * chat that reads it back, takes them onto its own record.
 *
 * A record only: it marks and holds no turn. Kept in the chats' own table, under a key of its
 * own, and merged at each write, so an edit adds to it and never takes away.
 *
 * @module services/core/turn-power/mark-record/work-words
 */
import type { ReadMarkSource } from './mark-source.js';
import { addEverOutside, everOutsideOf, recordToPassOn } from './ever-outside.js';

/** The kinds of saved work whose words another chat reads later. */
export type SavedWorkKind = 'schedule' | 'todo';

/** The key a piece of saved work is recorded under. */
const keyOf = (kind: SavedWorkKind, id: string): string => `work:${kind}:${id}`;

/**
 * Add sources to a piece of saved work's record.
 *
 * @param kind - What it is.
 * @param id - Its id.
 * @param sources - What the words written on it passed on.
 */
export function addWorkWords(
  kind: SavedWorkKind,
  id: string,
  sources: readonly ReadMarkSource[]
): void {
  addEverOutside(keyOf(kind, id), sources);
}

/**
 * Keep, with a piece of saved work, what the chat that just wrote on it passes on.
 *
 * @param kind - What it is.
 * @param id - Its id.
 * @param writer - The writing chat, from the verified caller; none when nobody knows it, which
 *   keeps an unknown source.
 */
export function noteWorkWriter(
  kind: SavedWorkKind,
  id: string,
  writer: string | null | undefined
): void {
  addWorkWords(kind, id, recordToPassOn(writer));
}

/**
 * Copy a piece of saved work's record to a chat that got its words.
 *
 * @param kind - What it is.
 * @param id - Its id.
 * @param chat - The chat its turn runs in, or that read it.
 */
export function carryWorkWords(kind: SavedWorkKind, id: string, chat: string): void {
  addEverOutside(chat, recordToPassOn(keyOf(kind, id)));
}

/**
 * Whether a piece of saved work's record names anything, or cannot be read.
 *
 * @param kind - What it is.
 * @param id - Its id.
 */
export function workWordsKept(kind: SavedWorkKind, id: string): boolean {
  return everOutsideOf(keyOf(kind, id)).length > 0;
}
