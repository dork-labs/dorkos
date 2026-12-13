/**
 * Who hears that a running turn was just marked as one that read outside text
 * (`markRunningTurnOutsider`): for a runtime whose turn cannot re-read its marks at each call,
 * such as Codex's launch-time sandbox (DOR-5023), so it can stop the turn and launch the next one
 * held.
 *
 * @module services/core/turn-power/running-turn-marks
 */

import { logger } from '../../../lib/logger.js';

/** A listener, told the ids a mark was recorded under and how to read any id's primary. */
type MarkListener = (sessionIds: readonly string[], primaryOf: (id: string) => string) => void;

const listeners = new Set<MarkListener>();

/**
 * Hear each time the running turn of `sessionId` is marked as one that read outside text, under
 * that id or any id of the same chat (its primary id, as `marksOf` reads it).
 *
 * @param sessionId - The turn's session.
 * @param onMarked - Called after the mark is recorded.
 * @returns Stops listening.
 */
export function onRunningTurnOutsider(sessionId: string, onMarked: () => void): () => void {
  const listener: MarkListener = (ids, primaryOf) => {
    const primary = primaryOf(sessionId);
    if (ids.some((id) => id === sessionId || primaryOf(id) === primary)) onMarked();
  };
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * How many listen now.
 *
 * @internal Exported for testing.
 */
export function runningTurnListenerCount(): number {
  return listeners.size;
}

/**
 * Tell every listener a running turn was just marked. A listener's failure never undoes the mark.
 *
 * @param sessionIds - The ids the mark was recorded under.
 * @param primaryOf - The id a chat's state is filed under, for any of its ids.
 */
export function tellRunningTurnOutsider(
  sessionIds: readonly string[],
  primaryOf: (id: string) => string
): void {
  for (const listener of [...listeners]) {
    try {
      listener(sessionIds, primaryOf);
    } catch (err) {
      // The mark stands; a listener that failed may have left a turn running that should stop.
      logger.warn('[turn-power] a running-turn mark listener failed', { err });
    }
  }
}
