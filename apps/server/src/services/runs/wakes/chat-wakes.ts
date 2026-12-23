/**
 * A chat's watches as the session snapshot carries them (spec
 * `one-wake-and-watchers` §8.2), read from the installed run record.
 *
 * @module services/runs/wakes/chat-wakes
 */
import type { ChatWakes } from '@dorkos/shared/wake-schemas';
import { logger } from '../../../lib/logger.js';
import { getRunRecord } from '../index.js';

/**
 * A chat's watches: what the session snapshot carries and `wakes_update`
 * repeats. Empty before startup wired the record, and when the store cannot
 * be read: a snapshot must still go out.
 *
 * @param sessionId - The chat, by any id it answers to.
 */
export function chatWakes(sessionId: string): ChatWakes {
  const none: ChatWakes = { watching: [], pending: [], ended: [] };
  const record = getRunRecord();
  if (!record) return none;
  try {
    return record.wakeView.chat(record.wakeView.keyOf(sessionId));
  } catch (err) {
    logger.warn('[wakes] could not read a chat’s watches', {
      sessionId,
      error: err instanceof Error ? err.message : String(err),
    });
    return none;
  }
}
