/**
 * What a `chat_stop` does to the messages other chats queued to the chat it
 * stops: each is dropped before it runs, and its sender's record says why.
 *
 * Queue rows go only while a turn runs there, or while the chat waits for an
 * agent program to start its next one: that wait is what the stop ends. A stop that finds nothing running
 * leaves them: a finished chat's waiting messages (held behind its background
 * work, say) still run. On Dec 23 a stop that "failed" because the chat was not
 * running dropped eight such rows unread. A message still waiting to be handed
 * over (for a free slot, or for the chat to open) is taken back either way.
 *
 * @module services/conversations/chat-messages/stops/drop-queued-chat-messages
 */
import { isChatClientId } from '@dorkos/shared/chat-client-id';
import type { ChatMessageStore } from '../chat-message-store.js';
import { withdrawWaitingChatMessages, type ChatTurnPort } from '../sending/chat-turn-hand-over.js';

/** What {@link dropQueuedChatMessages} needs. */
export interface DropQueuedChatMessagesDeps {
  /** Whether a chat has a turn running. */
  isBusy: (sessionId: string) => Promise<boolean>;
  /** Whether a chat's next message waits for an agent program (`slot-hold.ts`). */
  waitsForProgram: (sessionId: string) => boolean;
  /** End the chat's waits whose words are no queue row, a chat's first message say. Returns how many. */
  endWaits: (sessionId: string) => number;
  /** A chat's queue rows still waiting, head first. */
  queued: (sessionId: string) => readonly { id: string; enqueuedBy: string }[];
  /** Cancel one queue row; true when it was there to cancel. */
  cancel: (sessionId: string, rowId: string) => boolean;
  /** The turn port, whose waiting hand-overs are withdrawn. */
  turns?: ChatTurnPort;
  /** The chat-message store, whose senders' records are marked failed. */
  store: Pick<ChatMessageStore, 'listByQueueMessage' | 'update'> &
    Parameters<typeof withdrawWaitingChatMessages>[1];
  /** Tell a chat's windows its messaging changed. */
  emitActivity: (sessionId: string) => void;
}

/**
 * Drop every message another chat queued to `chatId`, before the stop ends its
 * turn, so that turn's end cannot release one of them. A person's own queued
 * words stay. No queue row is dropped when no turn runs there and none waits for a program.
 *
 * @param deps - What it needs.
 * @param chatId - The chat being stopped.
 * @param why - The failure reason each sender reads.
 * @returns How many messages were dropped, and whether the chat was waiting for a program.
 */
export async function dropQueuedChatMessages(
  deps: DropQueuedChatMessagesDeps,
  chatId: string,
  why: string
): Promise<{ dropped: number; waited: boolean }> {
  // A message still waiting to be handed over (for a free slot, or for the
  // chat to open) is taken back whether or not a turn runs: it has not started.
  const withdrawn = withdrawWaitingChatMessages(deps.turns, deps.store, chatId, why);
  for (const row of withdrawn) deps.emitActivity(row.fromSessionId);
  const busy = await deps.isBusy(chatId).catch(() => false);
  // Synchronous from here on: the turn ending cannot release a row mid-drop.
  const waited = deps.waitsForProgram(chatId);
  if (!busy && !waited) return { dropped: 0, waited };
  let dropped = deps.endWaits(chatId);
  for (const queued of deps.queued(chatId)) {
    if (!isChatClientId(queued.enqueuedBy)) continue;
    for (const chatRow of deps.store.listByQueueMessage(queued.id)) {
      deps.store.update(chatRow.id, { status: 'failed', failureReason: why });
      deps.emitActivity(chatRow.fromSessionId);
    }
    if (deps.cancel(chatId, queued.id)) dropped += 1;
  }
  return { dropped, waited };
}
