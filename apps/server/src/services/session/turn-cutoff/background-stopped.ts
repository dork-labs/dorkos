/**
 * The one-time note owed to a chat's next turn when a person stopped all of
 * its background work (DOR-3844, "Stop all background work").
 *
 * The agent may be waiting on a background command or a helper agent for a
 * result that will now never come. Its next turn is told what happened, once,
 * in plain system words, and whether DorkOS saw all of it stop: when it could
 * not confirm that, the note says some of it may still be running and never
 * says it stopped.
 *
 * Held in memory and keyed by the primary session id, in a slot of its own, on
 * the same terms as the timers note (`timers-stopped.ts`): a later stop before
 * that turn replaces the earlier note.
 *
 * @module services/session/turn-cutoff/background-stopped
 */
import type { AdditionalContext, BackgroundStoppedData } from '@dorkos/shared/additional-context';
import { primaryOf } from '../resolution/session-key-registry.js';
import { takeTimersStoppedForTurn } from './timers-stopped.js';

/** Notes owed to each chat's next turn, keyed by primary session id. */
const owed = new Map<string, BackgroundStoppedData>();

/**
 * The note the agent's next turn carries, rendered by every runtime.
 *
 * @param data - What became of the work, and when it was stopped.
 */
export function formatBackgroundStopped(data: BackgroundStoppedData): string {
  const outcome =
    data.answer === 'ended'
      ? 'All of it stopped.'
      : 'DorkOS could not confirm that all of it stopped, so some of it may still be running.';
  return (
    `A person stopped all of this chat's background work at ${new Date(data.at).toISOString()}: ` +
    `the background commands and helper agents it had running. ${outcome} ` +
    'Do not wait for results from that work. Start it again only if it is still needed.'
  );
}

/**
 * Record that a person stopped the chat's background work, so its next turn
 * is told.
 *
 * @param sessionId - Any id the chat is known by.
 * @param data - What became of the work, and when.
 */
export function noteBackgroundStopped(sessionId: string, data: BackgroundStoppedData): void {
  owed.set(primaryOf(sessionId), data);
}

/**
 * Take the note owed to this chat's next turn into that turn's context, as a
 * `background_stopped` block. Returns what it took, so a dispatch that never
 * starts can hand it back with {@link restoreBackgroundStopped}.
 *
 * @param bag - The turn's context.
 * @param sessionId - Any id the chat is known by.
 */
export function takeBackgroundStoppedForTurn(
  bag: AdditionalContext,
  sessionId: string
): BackgroundStoppedData | null {
  const key = primaryOf(sessionId);
  const data = owed.get(key);
  if (data === undefined) return null;
  owed.delete(key);
  bag.push({ kind: 'background_stopped', scope: 'per-turn', data });
  return data;
}

/**
 * Take both "stopped" notes a turn may be owed: that DorkOS ended the
 * process the chat's timers lived in (`timers-stopped.ts`), and that a person
 * stopped all its background work. Each keeps its own slot and block.
 *
 * @param bag - The turn's context.
 * @param sessionId - Any id the chat is known by.
 * @returns What was taken, as the dispatch's cleanup holds it.
 */
export function takeStoppedNotesForTurn(bag: AdditionalContext, sessionId: string) {
  return {
    owedTimers: takeTimersStoppedForTurn(bag, sessionId),
    owedBackground: takeBackgroundStoppedForTurn(bag, sessionId),
  };
}

/**
 * Hand back a note a dispatch took but never delivered, unless a newer one has
 * been noted since.
 *
 * @param sessionId - Any id the chat is known by.
 * @param data - The note that was taken.
 */
export function restoreBackgroundStopped(sessionId: string, data: BackgroundStoppedData): void {
  const key = primaryOf(sessionId);
  if (!owed.has(key)) owed.set(key, data);
}

/**
 * Drop a chat's owed note, for a chat that is going away.
 *
 * @param sessionId - Any id the chat is known by.
 */
export function forgetBackgroundStopped(sessionId: string): void {
  owed.delete(primaryOf(sessionId));
}

/** Clear every owed note. For tests. */
export function resetBackgroundStopped(): void {
  owed.clear();
}
