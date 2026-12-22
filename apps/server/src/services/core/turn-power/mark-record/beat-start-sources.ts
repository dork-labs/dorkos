/**
 * Why a heartbeat's turn starts marked (spec `fewer-asks` §8.2.1): it reads what an earlier beat
 * raised, and that beat was marked, or has no record of whether it was. The beat notes the sources
 * by its chat just before it launches; the mark record writes them when that chat's turn starts
 * marked as a heartbeat (`recordTurnStartMarks`). For the record only: no gate reads them.
 *
 * @module services/core/turn-power/mark-record/beat-start-sources
 */
import type { ReadMarkSource } from './mark-source.js';

/** How many chats' notes are kept, oldest dropped first. */
const MAX_NOTES = 1_000;

const notes = new Map<string, readonly ReadMarkSource[]>();

/**
 * Note why a beat's turn in this chat will start marked; an empty list clears an earlier note.
 *
 * @param sessionId - The beat chat, by its first id.
 * @param sources - Why it will start marked.
 */
export function noteBeatStartSources(sessionId: string, sources: readonly ReadMarkSource[]): void {
  notes.delete(sessionId);
  if (sources.length === 0) return;
  notes.set(sessionId, sources);
  if (notes.size > MAX_NOTES) notes.delete(notes.keys().next().value!);
}

/**
 * Take the note for a chat's starting turn, once.
 *
 * @param sessionId - The chat, by its first id.
 */
export function takeBeatStartSources(sessionId: string): readonly ReadMarkSource[] {
  const sources = notes.get(sessionId) ?? [];
  notes.delete(sessionId);
  return sources;
}

/**
 * Forget every note.
 *
 * @internal Exported for testing only.
 */
export function resetBeatStartSources(): void {
  notes.clear();
}
