/**
 * Pure helpers for mapping history messages and reconciling tagged (streaming)
 * messages with server-confirmed history.
 *
 * Extracted from `use-chat-session.ts` to keep the hook under the file-size
 * threshold and to allow unit testing without React context.
 *
 * @module features/chat/model/stream-history-helpers
 */
import type { HistoryMessage, MessagePart } from '@dorkos/shared/types';
import type { ChatMessage } from '../chat-types';
import { deriveFromParts } from './stream-event-helpers';

/** Each history array's mapped copy, kept as long as the array itself lives. */
const mappedHistory = new WeakMap<readonly HistoryMessage[], ChatMessage[]>();

/**
 * Map a whole history to `ChatMessage`s, once per history array.
 *
 * The stream store keeps the SAME history array across every live event of a
 * turn (it only replaces it when history itself changes), so the projection
 * that runs on each event can reuse the last mapping instead of rebuilding
 * every message of a long chat per streamed word (DOR-2895). Reusing the same
 * objects also lets rows that did not change keep their identity.
 *
 * The result is shared: treat it, and every message in it, as read-only.
 *
 * @param history - The server history, as the stream store holds it.
 */
export function mapHistoryMessages(history: readonly HistoryMessage[]): readonly ChatMessage[] {
  let mapped = mappedHistory.get(history);
  if (!mapped) {
    mapped = history.map(mapHistoryMessage);
    mappedHistory.set(history, mapped);
  }
  return mapped;
}

/**
 * Find the first assistant message after the last person's message.
 * A live tool call can overlap this stretch of history. A matching tool call
 * ID before it may belong to an earlier turn that reused the same number.
 * @param messages - Mapped history, in order.
 */
export function trailingAssistantRun(messages: readonly ChatMessage[]): number {
  let start = messages.length;
  while (start > 0 && messages[start - 1].role === 'assistant') start -= 1;
  return start;
}

/** Map a server `HistoryMessage` to the client `ChatMessage` format. */
export function mapHistoryMessage(m: HistoryMessage): ChatMessage {
  const parts: MessagePart[] = m.parts ? [...m.parts] : [];
  if (parts.length === 0) {
    if (m.content) {
      parts.push({ type: 'text', text: m.content });
    }
    if (m.toolCalls) {
      for (const tc of m.toolCalls) {
        parts.push({
          type: 'tool_call',
          toolCallId: tc.toolCallId,
          toolName: tc.toolName,
          input: tc.input,
          result: tc.result,
          status: tc.status,
          // Keyed off the OUTCOME, not the options array. A question whose
          // `questions` failed to parse still has an ending worth showing, and
          // gating on the array dropped it to a plain tool card (DOR-1293).
          ...(tc.questions || tc.questionOutcome
            ? {
                interactiveType: 'question' as const,
                questions: tc.questions,
                answers: tc.answers,
                // How it ENDED. Without it the renderer has only "not pending,
                // no answers" to go on, which is equally true of a question
                // that expired, one that was withdrawn, one that failed, and
                // one somebody else answered — and it read all four as
                // answered (DOR-1293).
                questionOutcome: tc.questionOutcome,
              }
            : {}),
          // A recorded answer is what turns a tool call back into a receipt on
          // a cold open. Its presence is also what identifies the call as a
          // permission prompt — the server only ever records an outcome for one
          // — exactly as `questions` identifies a question above. Dropping
          // these here left the server's durable answers stranded one step from
          // the renderer.
          ...(tc.approvalOutcome
            ? {
                interactiveType: 'approval' as const,
                approvalOutcome: tc.approvalOutcome,
                approvalResolvedAt: tc.approvalResolvedAt,
                approvalStartedAt: tc.approvalStartedAt,
                approvalReasonGiven: tc.approvalReasonGiven,
              }
            : {}),
        });
      }
    }
  }

  const derived = deriveFromParts(parts);
  return {
    id: m.id,
    role: m.role,
    content: derived.content,
    toolCalls: derived.toolCalls.length > 0 ? derived.toolCalls : undefined,
    parts,
    timestamp: m.timestamp || '',
    messageType: m.messageType,
    compactMetadata: m.compactMetadata,
    commandName: m.commandName,
    commandArgs: m.commandArgs,
    ...(m.chatMessages && m.chatMessages.length > 0 ? { chatMessages: m.chatMessages } : {}),
    ...(m.roomMessage ? { roomMessage: m.roomMessage } : {}),
    ...(m.promptSource ? { promptSource: m.promptSource } : {}),
  };
}

/**
 * Reconcile tagged (optimistic) messages with server history.
 *
 * Tagged messages are client-side placeholders created during streaming
 * (`_streaming: true`). When server history arrives, this function:
 *
 * 1. Matches the tagged user message by exact content.
 * 2. Matches the tagged assistant message by position (immediately after the
 *    matched user), carrying over client-only subagent parts.
 * 3. Appends any remaining new server messages.
 *
 * Each match emits a `setMessages` updater; the caller collects and applies
 * them in order.
 */
export function reconcileTaggedMessages(
  currentMessages: ChatMessage[],
  history: HistoryMessage[],
  setMessages: (fn: (prev: ChatMessage[]) => ChatMessage[]) => void
): void {
  const currentIds = new Set(currentMessages.map((m) => m.id));
  const taggedMessages = currentMessages.filter((m) => m._streaming);

  const taggedUser = taggedMessages.find((m) => m.role === 'user');
  const taggedAssistant = taggedMessages.find((m) => m.role === 'assistant');

  const newMessages: HistoryMessage[] = [];
  let matchedUserIdx = -1;

  for (let i = 0; i < history.length; i++) {
    const serverMsg = history[i];
    if (currentIds.has(serverMsg.id)) continue;

    // Try to match tagged user message by exact content
    if (taggedUser && serverMsg.role === 'user' && serverMsg.content === taggedUser.content) {
      matchedUserIdx = i;
      // Replace tagged user with server version, clear tag
      setMessages((prev) =>
        prev.map((m) =>
          m.id === taggedUser.id ? { ...mapHistoryMessage(serverMsg), _streaming: false } : m
        )
      );
      continue;
    }

    // Match tagged assistant by position (immediately after matched user)
    if (
      taggedAssistant &&
      matchedUserIdx >= 0 &&
      i === matchedUserIdx + 1 &&
      serverMsg.role === 'assistant'
    ) {
      // Carry over background task parts not already in the server response (the
      // transcript parser may or may not extract them depending on SDK version).
      const serverMapped = mapHistoryMessage(serverMsg);
      const serverTaskIds = new Set(
        serverMapped.parts.filter((p) => p.type === 'background_task').map((p) => p.taskId)
      );
      const clientOnlyParts = taggedAssistant.parts.filter(
        (p) => p.type === 'background_task' && !serverTaskIds.has(p.taskId)
      );
      const mergedParts =
        clientOnlyParts.length > 0
          ? [...serverMapped.parts, ...clientOnlyParts]
          : serverMapped.parts;

      setMessages((prev) =>
        prev.map((m) =>
          m.id === taggedAssistant.id
            ? { ...serverMapped, parts: mergedParts, _streaming: false }
            : m
        )
      );
      continue;
    }

    // No match — append as new message (existing behavior)
    newMessages.push(serverMsg);
  }

  if (newMessages.length > 0) {
    setMessages((prev) => [...prev, ...newMessages.map(mapHistoryMessage)]);
  }
}
