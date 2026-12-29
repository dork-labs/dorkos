/**
 * A chat whose agent has moved to another computer takes no new turn (spec
 * `space-computer-contract` §9, step W18), so a message to it is refused before
 * anything is saved. A message to the agent itself opens a new chat, where the
 * agent runs now (`chat-target.ts`).
 *
 * @module services/conversations/chat-messages/sending/chat-stays-on
 */
import { chatStaysOnSentence } from '../../../../lib/sends/chat-stays-on.js';
import { ChatMessageError } from '../chat-message-error.js';
import type { ChatCaller, ChatMessageServiceDeps } from '../chat-message-service.js';
import { noSuchChat } from '../chat-target.js';

/**
 * Refuse a message to a chat that stays behind.
 *
 * Only a sender that may see the chat hears where it stays. Any other gets the
 * answer a chat that does not exist gives, so the refusal tells it nothing.
 *
 * @param deps - Where a chat stays, and who may see it.
 * @param caller - The sending chat.
 * @param sessionId - The chat the message goes to, or `null` for one not open yet.
 * @throws ChatMessageError when the chat stays behind.
 */
export function assertChatTakesTurns(
  deps: Pick<ChatMessageServiceDeps, 'turns' | 'maySeeChat'>,
  caller: ChatCaller,
  sessionId: string | null
): void {
  const staysOn = sessionId === null ? undefined : deps.turns?.staysOn?.(sessionId);
  if (sessionId === null || !staysOn) return;
  if (!deps.maySeeChat?.(caller, sessionId)) throw noSuchChat();
  throw new ChatMessageError(
    'NOT_ALLOWED',
    `${chatStaysOnSentence(staysOn)} Send to its agent’s id to start a new chat with it.`
  );
}
