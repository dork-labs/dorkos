/**
 * Spin-offs a person cleared of their launcher's carried mark (spec `fewer-asks` item 12), and
 * what their file reads still owe the launcher. A cleared chat starts unmarked, having read only
 * the brief a person saw, but its launcher can leave words in a file for it to read later. So a
 * file the cleared chat reads that changed since its launcher first took outside words carries the
 * launcher's sources, as a read of the launcher's own words would (`chatReadSources`).
 *
 * Fails closed: a launcher whose first outside time is unknown (its set opened unknown, a restart,
 * forgotten) makes every such read carry its sources, and a launcher with no recorded sources
 * carries an unknown one. The runtimes' read checks reach this through a port set at startup
 * (`runtimes/shared/tools/cleared-file-reads.ts`), so no runtime imports the space side for it.
 *
 * In memory only, like the sources themselves. A restart forgets which chats were cleared.
 *
 * @module services/core/turn-power/cleared-spin-offs
 */
import type { ReadMarkSource } from '@dorkos/shared/computer-records';
import { primaryOf } from '../../../session/resolution/session-key-registry.js';
import { chatReadSources } from '../chat-outside-words.js';
import { firstOutsideAtOf } from '../live-outsider-turns.js';
import { UNKNOWN_READ_SOURCE } from '../mark-record/mark-source.js';

/** How many cleared chats are remembered; the oldest is forgotten first. */
const MEMORY = 10_000;

/** Cleared chat (by each id it was started or settled under) → its launcher chat. */
const cleared = new Map<string, string>();

/**
 * Note that a chat started cleared of its launcher's carried mark. Called only by `session_start`
 * after a person's yes was spent on the launch, under the id it minted and again under the id the
 * chat settled on.
 *
 * @param chat - The cleared chat.
 * @param launcher - The chat that started it.
 */
export function noteClearedSpinOff(chat: string, launcher: string): void {
  cleared.delete(chat);
  cleared.set(chat, launcher);
  while (cleared.size > MEMORY) cleared.delete(cleared.keys().next().value!);
}

/** What a cleared chat's file reads owe its launcher. */
export interface ClearedReadOwed {
  /**
   * When the launcher first took outside words (epoch ms), or `undefined` when that is not known:
   * then every read counts as one of a changed file.
   */
  since: number | undefined;
  /** The launcher's sources, as a read of its words passes them on; never empty. */
  sources: readonly ReadMarkSource[];
}

/**
 * What this chat's file reads owe its launcher, or `undefined` for a chat that was not cleared.
 *
 * @param sessionId - The chat reading, by any id it answers to.
 */
export function clearedReadOwed(sessionId: string): ClearedReadOwed | undefined {
  const launcher = cleared.get(sessionId) ?? cleared.get(primaryOf(sessionId));
  if (launcher === undefined) return undefined;
  const sources = chatReadSources(launcher);
  return {
    since: firstOutsideAtOf(primaryOf(launcher)),
    sources: sources.length > 0 ? sources : [UNKNOWN_READ_SOURCE],
  };
}

/**
 * Forget every cleared chat.
 *
 * @internal Exported for testing only — the record outlives one test.
 */
export function resetClearedSpinOffs(): void {
  cleared.clear();
}
