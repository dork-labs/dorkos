/**
 * What a `chat_stop` does to the messages other chats queued to the chat it
 * stops: each is dropped before it runs, and its sender's record says why.
 *
 * Only for a stop that stops a running turn. A stop that finds nothing running
 * changes nothing: a finished chat's waiting messages (held behind its
 * background work, say) still run. On Dec 23 a stop that "failed" because the
 * chat was not running dropped eight such messages unread.
 *
 * @module services/conversations/chat-messages/stops/drop-queued-chat-messages
 */
import { isChatClientId } from '@dorkos/shared/chat-client-id';
import { getMessageQueueStore } from '../../../session/message-queue-store.js';
import { queueKeyOf } from '../../../session/resolution/session-key-registry.js';
import { cancelQueuedMessage } from '../../../session/queued-message-edits.js';
import type { ChatMessageStore } from '../chat-message-store.js';
import { withdrawWaitingChatMessages, type ChatTurnPort } from '../sending/chat-turn-hand-over.js';

/** What {@link dropQueuedChatMessages} needs. */
export interface DropQueuedChatMessagesDeps {
  /** The turn port, whose waiting hand-overs are withdrawn. */
  turns?: ChatTurnPort;
  /** The chat-message store, whose senders' records are marked failed. */
  store: Pick<ChatMessageStore, 'listByQueueMessage' | 'update'> &
    Parameters<typeof withdrawWaitingChatMessages>[1];
  /** Tell a chat's windows its messaging changed. */
  emitActivity: (sessionId: string) => void;
}

/**
 * Drop every message another chat queued to `chatId`, synchronously, so the
 * turn a stop is about to end cannot release one of them. A person's own
 * queued words are left in place.
 *
 * @param deps - What it needs.
 * @param chatId - The chat being stopped.
 * @param why - The failure reason each sender reads.
 * @returns How many queue rows were dropped.
 */
export function dropQueuedChatMessages(
  deps: DropQueuedChatMessagesDeps,
  chatId: string,
  why: string
): number {
  const withdrawn = withdrawWaitingChatMessages(deps.turns, deps.store, chatId, why);
  for (const row of withdrawn) deps.emitActivity(row.fromSessionId);
  let dropped = 0;
  for (const queued of getMessageQueueStore()?.list(queueKeyOf(chatId)) ?? []) {
    if (!isChatClientId(queued.enqueuedBy)) continue;
    for (const chatRow of deps.store.listByQueueMessage(queued.id)) {
      deps.store.update(chatRow.id, { status: 'failed', failureReason: why });
      deps.emitActivity(chatRow.fromSessionId);
    }
    if (cancelQueuedMessage(chatId, queued.id)) dropped += 1;
  }
  return dropped;
}
