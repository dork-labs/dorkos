/**
 * Where a sent chat message stands, told truthfully (DOR-2994).
 *
 * A sender could not tell "queued behind a turn that may run for hours" from
 * "lost": the receipt gave a bare position and `chat_read` gave nothing. These
 * helpers say what is ahead of a waiting message, and why one failed, for both.
 *
 * @module services/conversations/chat-messages/chat-queue-standing
 */
import type { ChatMessageRow } from '@dorkos/db';
import type { ChatMessageStatus } from '@dorkos/shared/chat-messages';
import { SESSIONS } from '../../../config/constants.js';
import { getMessageQueueStore } from '../../session/message-queue-store.js';
import { emitQueueUpdate } from '../../session/queue-stream-events.js';
import { queueKeyOf } from '../../session/resolution/session-key-registry.js';
import { slotWaitOf } from '../../session/message-dispatcher.js';
import type { ChatMessageStore } from './chat-message-store.js';
import { TURN_NO_ANSWER, type TurnRefusal } from '../../session/launch/turn-not-started.js';

/** How many of a chat's recent sends to one chat `chat_read` reports. */
export const YOUR_MESSAGES_MAX = 5;

/** Where a waiting message is in its chat's queue. */
export interface QueueStanding {
  /** 1-based place in line. */
  position: number;
  /** How many messages run before it. */
  ahead: number;
}

/**
 * One of the caller's own messages to a chat, as `chat_read` reports it; while
 * it waits, with its {@link QueueStanding}.
 */
export interface YourMessage extends Partial<QueueStanding> {
  id: string;
  status: ChatMessageStatus;
  sentAt: string;
  summary?: string;
  /** Set once it has waited a minute for a free agent: why, and for how long. */
  stillWaiting?: string;
  failureReason?: string;
}

/**
 * Since when a message has waited for a free agent on its computer, once that
 * is a minute or more; empty for any other message.
 *
 * @param row - The sent message's row.
 * @param now - The time now, epoch ms.
 */
export function waitingForAgent(
  row: Pick<ChatMessageRow, 'queueMessageId'>,
  now: number
): { waitingForAgentSince?: string } {
  const wait = row.queueMessageId ? slotWaitOf(row.queueMessageId) : undefined;
  if (!wait || now - wait.since < SESSIONS.STILL_WAITING_MS) return {};
  return { waitingForAgentSince: new Date(wait.since).toISOString() };
}

/** The same, as the sending agent reads it. */
function stillWaiting(row: ChatMessageRow): { stillWaiting?: string } {
  const now = Date.now();
  const { waitingForAgentSince: since } = waitingForAgent(row, now);
  if (since === undefined) return {};
  const minutes = Math.round((now - Date.parse(since)) / 60_000);
  const long = minutes < 120 ? `${minutes} min` : `${Math.round(minutes / 60)} hours`;
  return {
    stillWaiting:
      `Waiting ${long} so far: every agent on that computer is busy. ` +
      'It starts on its own when one is free, so don’t send it again.',
  };
}

/**
 * Where one queue row stands in its chat's queue, or `undefined` when it is
 * not waiting there (it started, or was taken off).
 *
 * @param chatId - The receiving chat.
 * @param queueMessageId - The queue row the message rides on.
 */
function queueStanding(chatId: string, queueMessageId: string): QueueStanding | undefined {
  const rows = getMessageQueueStore()?.list(queueKeyOf(chatId)) ?? [];
  const index = rows.findIndex((row) => row.id === queueMessageId);
  if (index < 0) return undefined;
  return { position: index + 1, ahead: index };
}

/**
 * Move a queue row to the head of its chat's queue.
 *
 * @param chatId - The receiving chat.
 * @param queueMessageId - The queue row.
 * @returns Its new position.
 */
export function moveToHead(chatId: string, queueMessageId: string): number {
  const queue = getMessageQueueStore();
  const head = queue?.list(queueKeyOf(chatId))[0];
  if (queue && head && head.id !== queueMessageId) {
    queue.move(queueMessageId, { before: head.id });
    emitQueueUpdate(chatId);
  }
  return 1;
}

/**
 * The place-in-line fields for a send's receipt: the full standing while the
 * row waits in the queue, else the dispatcher's bare position, else nothing.
 *
 * @param chatId - The receiving chat.
 * @param row - The sent message's row.
 * @param status - Its status after the send.
 * @param position - The dispatcher's position for it, when it gave one.
 */
export function waitingPlace(
  chatId: string,
  row: Pick<ChatMessageRow, 'queueMessageId'>,
  status: ChatMessageStatus,
  position: number | undefined
): Partial<QueueStanding> {
  if (status !== 'queued') return {};
  const standing = row.queueMessageId ? queueStanding(chatId, row.queueMessageId) : undefined;
  return standing ?? (position !== undefined ? { position } : {});
}

/** What a sender is told when its message was given up: no agent program came free in time. */
export const COMPUTER_BUSY_FAILURE =
  'Not delivered: every agent on that computer was busy. Send it again if it still matters.';

/**
 * What a sender is told when the chat it wrote to refused the turn before its
 * agent saw the message. Written for the sender: the refusing chat's own error
 * speaks to that chat's person ("answer the open request"), which the sender
 * cannot do and must not try to.
 */
const NOT_DELIVERED: Record<TurnRefusal | typeof TURN_NO_ANSWER, string> = {
  [TURN_NO_ANSWER]:
    'Not answered: that chat’s agent stopped on an error first, often a usage limit. ' +
    'It reads this on its next turn.',
  'warm-ceiling': 'Not delivered: every agent on that computer was busy. Send it again later.',
  'caller-revoked': 'Not delivered: whoever sent this no longer has access.',
  'pending-interaction': 'Not delivered: that chat is waiting on its person. Send it again later.',
  'crash-loop': 'Not delivered: that chat’s agent keeps stopping. Its person needs to look.',
  'account-pin':
    'Not delivered: that chat runs on another account. Its person needs to restart it.',
  'package-command-unavailable': 'Not delivered: the installed command is unavailable.',
  'runtime-not-ready':
    'Not delivered: the agent in that chat didn’t finish getting ready. Send it again.',
  'start-not-recorded':
    'Not delivered: that chat’s computer couldn’t record the message. Its person needs to look.',
  'stopped-before-start':
    'Not delivered: a person stopped that chat before its agent got the message.',
};

/**
 * Where a message stands once its turn has settled: `delivered` only when the
 * agent got to it, so a usage limit is not reported as an arrival (DOR-3287).
 *
 * @param outcome - How the turn settled.
 * @param reason - What the settled event says about it.
 */
export function settledStatus(
  outcome: 'ok' | 'failed',
  reason: string | undefined
): Extract<ChatMessageStatus, 'delivered' | 'failed'> {
  return outcome === 'ok' && reason !== TURN_NO_ANSWER ? 'delivered' : 'failed';
}

/**
 * Why a message's turn failed, for its sender.
 *
 * @param refusal - Why the agent never got to the message, when known.
 */
export function settledFailureReason(refusal: string | undefined): string {
  if (refusal === undefined) return 'The chat’s turn ended with an error.';
  return (
    NOT_DELIVERED[refusal as TurnRefusal] ??
    'Not delivered: that chat could not start. Send it again later.'
  );
}

/**
 * What a sender reads for a message that left its queue without running.
 *
 * @param reason - Why it left, as the dispatcher's `dropped` event says it.
 * @param together - How many messages were to run in that one turn.
 */
export function droppedReason(reason: string, together: number): string {
  if (reason === 'session_gone') return 'The chat it was waiting in no longer exists.';
  if (reason === 'sender_gone') {
    // One of them lost its access, and nothing here says which.
    return together > 1
      ? 'Not delivered: it was to run with a message whose sender no longer has access. Send it again.'
      : NOT_DELIVERED['caller-revoked'];
  }
  return 'Someone took it off the chat’s queue, or pressed Stop.';
}

/**
 * The caller's newest sends to one chat, oldest first, each with where it
 * stands, so a sender can tell waiting from delivered from lost.
 *
 * @param store - The chat-message store.
 * @param fromSessionId - The calling chat.
 * @param toSessionId - The chat being read.
 */
export function yourMessagesTo(
  store: ChatMessageStore,
  fromSessionId: string,
  toSessionId: string
): YourMessage[] {
  return store
    .latestSentTo(fromSessionId, toSessionId, YOUR_MESSAGES_MAX)
    .map((row) => yourMessage(row, toSessionId));
}

function yourMessage(row: ChatMessageRow, chatId: string): YourMessage {
  const queue =
    row.status === 'queued' && row.queueMessageId
      ? queueStanding(chatId, row.queueMessageId)
      : undefined;
  return {
    id: row.id,
    status: row.status,
    sentAt: row.createdAt,
    ...(row.summary ? { summary: row.summary } : {}),
    ...queue,
    ...stillWaiting(row),
    ...(row.failureReason ? { failureReason: row.failureReason } : {}),
  };
}
