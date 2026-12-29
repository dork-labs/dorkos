/**
 * The words for a chat that stays on the computer its agent has left (spec
 * `space-computer-contract` §9, step W18), in one place, so every door that
 * refuses a message there says the same.
 *
 * @module lib/sends/chat-stays-on
 */
import type { SessionStaysOn } from '@dorkos/shared/schemas';

/**
 * The sentence that says where a chat stays.
 *
 * Only for a caller that may see the chat: it names one of the person's computers.
 *
 * @param staysOn - Where it stays, as the chat's own read gives it.
 */
export function chatStaysOnSentence(staysOn: SessionStaysOn): string {
  return `This chat stays on ${staysOn.computerName ?? 'another computer'}.`;
}
