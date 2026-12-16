/**
 * The wake store's half of three facts the computer side reports about a
 * chat (spec `one-wake-and-watchers` §6.7): a re-key, a carry-over to another
 * account, and a chat that is gone. The space side never reads the computer
 * side's records of a chat; each change reaches it here, as a fact.
 *
 * @module services/runs/wakes/wake-facts
 */
import { logger } from '../../../lib/logger.js';
import type { DispatcherRunFeed } from '../../session/turn-port/index.js';
import type { WakeStore } from './wake-store.js';

/**
 * Run one wake store write, so a failure there is logged and stops nothing
 * else: the run record's own handling of the same fact still runs.
 */
function isolated(what: string, ids: Record<string, string>, write: () => void): void {
  try {
    write();
  } catch (err) {
    logger.error('[wakes] could not follow a chat', {
      what,
      ...ids,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * The dispatcher's feed with the wake store's handlers added:
 *
 * - `rekeyChat`: the chat's registrations move to the new key, then its runs,
 *   both inside the transaction the re-key is reported in (the queue store's).
 *   The registrations move first, so a re-key the run record refuses (both
 *   keys hold a live run) still moves them, as it still moves the queue rows;
 *   and a wake store that fails is logged, and the runs still move.
 * - `chatCarried`: the old chat's `active` registrations move to the new chat.
 * - `chatGone`: the chat's `active` registrations end `chat_gone`; nobody is told.
 *
 * Each wake store write is isolated: its failure is logged, never thrown.
 *
 * @param feed - The run record's own feed.
 * @param wakes - The wake store.
 */
export function withWakeFacts(feed: DispatcherRunFeed, wakes: WakeStore): DispatcherRunFeed {
  return {
    ...feed,
    rekeyChat: (fromChatKey, toChatKey) => {
      isolated('rekey', { fromChatKey, toChatKey }, () => wakes.rekeyChat(fromChatKey, toChatKey));
      feed.rekeyChat(fromChatKey, toChatKey);
    },
    chatCarried: (fromChatKey, toChatKey) => {
      isolated('carry', { fromChatKey, toChatKey }, () => wakes.carryChat(fromChatKey, toChatKey));
      feed.chatCarried(fromChatKey, toChatKey);
    },
    chatGone: (chatKey) => {
      isolated('gone', { chatKey }, () => wakes.endForGoneChat(chatKey));
      feed.chatGone(chatKey);
    },
  };
}
