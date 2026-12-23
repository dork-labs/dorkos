/**
 * A chat's live status as `chat_read` and `running_chats` read it: the
 * projector's lifecycle, whether it waits on a person, and how many queued
 * messages have not started yet.
 *
 * The queue is part of it because a chat whose turn ended with messages still
 * waiting is not finished. A held message (one waiting on the agent's
 * background work) can wait hours; a reader told "done" all that time stops the
 * chat, and the stop drops every message waiting there.
 *
 * @module services/conversations/chat-messages/screen/chat-live-status
 */
import type { SessionStatus } from '@dorkos/shared/session-stream';
import { getMessageQueueStore } from '../../../session/message-queue-store.js';
import { queueKeyOf } from '../../../session/resolution/session-key-registry.js';
import { peekProjector } from '../../../session/session-state-projector.js';
import { awaitsPersonSend } from '../../../session/message-dispatcher/pause-hold.js';

/** What a reader is told about a chat with a live projector. */
export interface LiveChatStatus {
  /** The projector's status. */
  status: SessionStatus;
  /** Whether a prompt there waits on someone. */
  needsYou: boolean;
  /** Queued messages that have not started a turn yet. */
  waiting?: number;
}

/**
 * How many queued messages on a chat will start a turn of their own and have
 * not yet. A person's words a pause held wait for their Send, not for the chat,
 * so they are not counted: nothing starts them until that person acts.
 *
 * @param sessionId - The chat, in any id it answers to.
 */
export function waitingMessagesOf(sessionId: string): number {
  const rows = getMessageQueueStore()?.list(queueKeyOf(sessionId)) ?? [];
  return rows.filter((row) => !awaitsPersonSend(row.id)).length;
}

/**
 * A chat's live status, or null when no live projector holds it.
 *
 * @param sessionId - The chat.
 */
export function liveChatStatus(sessionId: string): LiveChatStatus | null {
  const projector = peekProjector(sessionId);
  if (!projector) return null;
  return {
    status: projector.getStatus(),
    needsYou: projector.hasPendingInteractions(),
    waiting: waitingMessagesOf(sessionId),
  };
}
