/**
 * **The person first** (spec `spin-off-chats` §3): a message a person (or
 * anything but another chat) queues goes ahead of every row another chat
 * sent, so a busy agent answers its person before its peers.
 *
 * @module services/session/message-dispatcher/person-first
 */
import { isChatClientId } from '@dorkos/shared/chat-client-id';
import { getMessageQueueStore } from '../message-queue-store.js';

/**
 * Move a just-accepted row ahead of the first row another chat sent, unless
 * another chat sent it too. Done as a real move, so the queue a window shows
 * is the order it runs in, and a person can still reorder by hand afterwards.
 *
 * @param queueKey - The queue the row waits in.
 * @param rowId - The row just accepted.
 * @param clientId - Who sent it.
 */
export function putPersonFirst(queueKey: string, rowId: string, clientId: string): void {
  if (isChatClientId(clientId)) return;
  const store = getMessageQueueStore();
  const firstChatRow = store
    ?.list(queueKey)
    .find((row) => row.id !== rowId && isChatClientId(row.enqueuedBy));
  if (store && firstChatRow) store.move(rowId, { before: firstChatRow.id });
}
