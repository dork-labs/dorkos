import type { Message } from '@earendil-works/pi-ai';

/**
 * Drop the thinking a Claude model wrote before the latest instruction or tool change.
 *
 * Claude signs each thinking block with the instructions, tools and messages it was written
 * after. Claude 5.6 refuses the whole request (HTTP 400) when a block comes back under a
 * different start. Doe folds every later system message into that start, so a tool found by search,
 * a changed instruction file or a compaction snapshot breaks all the thinking before it.
 *
 * Only the oldest blocks go: Claude accepts a history whose leading thinking is gone, so what it
 * wrote after the change is kept, and so are all text, tool calls and results. This needs no beta
 * header, which a gateway in between may refuse. Other vendors' models are untouched.
 *
 * @param modelId - The model the request goes to, as the service names it.
 * @param messages - The transcript, with its system messages still in place.
 * @returns The same array when there is nothing to drop.
 */
export function withoutStaleThinking(modelId: string, messages: Message[]): Message[] {
  if (!modelId.includes('claude')) return messages;
  const changedAt = messages.map((message) => message.role).lastIndexOf('system');
  if (changedAt < 1) return messages;
  return messages.map((message, index) => {
    if (index > changedAt || message.role !== 'assistant' || !Array.isArray(message.content))
      return message;
    return {
      ...message,
      content: message.content.flatMap((block) => {
        if (block.type === 'thinking') return [];
        if (block.type !== 'toolCall' || !block.thoughtSignature) return [block];
        const { thoughtSignature: _signature, ...call } = block;
        return [call];
      }),
    };
  });
}
