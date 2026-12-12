/**
 * The `chatCarried` fact (spec `one-wake-and-watchers` §6.7): the carry-over
 * tells the space side that a chat's work went on in a new chat on another
 * account, so what the old chat waited on can move there. The carry-over
 * never moves a registration itself; it reports, and the space side decides.
 *
 * @module services/session/turn-port/chat-carried
 */
import { logger } from '../../../lib/logger.js';
import { queueKeyOf } from '../resolution/session-key-registry.js';
import { turnFacts } from './facts.js';

/**
 * Report that `fromSessionId`'s work goes on in `toSessionId`, both by the id
 * their queue rows are kept under. Called once the new chat has started.
 * Never throws: the new chat already runs, and a lost report only leaves the
 * old chat's watches where they were, where a person can still stop them.
 *
 * @param fromSessionId - The old chat, by any id it answers to.
 * @param toSessionId - The new chat, by any id it answers to.
 */
export function reportChatCarried(fromSessionId: string, toSessionId: string): void {
  const feed = turnFacts()?.dispatcher;
  if (!feed) return;
  try {
    feed.chatCarried(queueKeyOf(fromSessionId), queueKeyOf(toSessionId));
  } catch (err) {
    logger.error('[turn-port] the space side refused a carried chat', {
      fromSessionId,
      toSessionId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
