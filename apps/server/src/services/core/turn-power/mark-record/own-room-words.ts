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
 * In memory only: a restart forgets every verdict, which reads as unknown and keeps the card.
 *
 * @module services/core/turn-power/mark-record/own-room-words
 */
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

/**
 * Forget every verdict.
 *
 * @internal Exported for testing only — the record outlives one test.
 */
export function resetOwnRoomWords(): void {
  pending.clear();
}
