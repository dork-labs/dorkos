/**
 * Who started the chain of each message on its way into a chat, noted by the server under the
 * message's own id just before it is handed over, and taken once by the level seam. No
 * `MessageOpts` field carries it, so a task, a tool, a route or a relay cannot claim one by what it
 * passes (the shape `held-chat-mark.ts` uses for the owner's own send).
 *
 * @module services/core/turn-power/chain-origin/message-origins
 */
import type { ChainOrigin } from '@dorkos/shared/turn-start-carries';
import { primaryOf } from '../continuation-hold.js';

/** How many notes wait at once, oldest dropped first: a dropped one reads as `unknown`. */
const MEMORY = 10_000;

/** Each noted message's origin, and the chat it was noted for (under that chat's first id). */
const notes = new Map<string, { chat: string; origin: ChainOrigin }>();

/**
 * Note who started the chain of a message about to launch in a chat or join its running turn, or
 * drop an earlier note for it, so a note never outlives the hand-over it was made for.
 *
 * @param messageId - The id the runtime is handed the message with.
 * @param sessionId - The chat it goes to.
 * @param origin - Who started its chain; `undefined` when nothing recorded one.
 */
export function noteMessageOrigin(
  messageId: string,
  sessionId: string,
  origin: ChainOrigin | undefined
): void {
  notes.delete(messageId);
  if (origin === undefined) return;
  notes.set(messageId, { chat: primaryOf(sessionId), origin });
  if (notes.size > MEMORY) notes.delete(notes.keys().next().value!);
}

/**
 * Take a message's note, once, and only in the chat it was made for.
 *
 * @param messageId - The id the runtime was handed the message with.
 * @param sessionId - The chat it reached.
 */
export function takeMessageOrigin(
  messageId: string | undefined,
  sessionId: string
): ChainOrigin | undefined {
  const note = messageId === undefined ? undefined : notes.get(messageId);
  if (messageId === undefined || note === undefined) return undefined;
  notes.delete(messageId);
  return note.chat === primaryOf(sessionId) ? note.origin : undefined;
}

/** Forget every note, as a restart does. */
export function resetMessageOrigins(): void {
  notes.clear();
}
