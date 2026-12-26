/**
 * What a chat that already has a route says when another is asked for ("one chat,
 * one agent"): the store's conflict error and the claim feed's `409` share it, so
 * the two cannot drift.
 *
 * @module services/relay/chat-routes/chat-taken-sentence
 */

/** The route that already holds a chat, as the sentence names it. */
export interface ChatHolder {
  readonly chatId?: string | undefined;
  readonly adapterId: string;
  readonly agentId: string;
  /** The holding route's id. */
  readonly id: string;
}

/**
 * The sentence naming the route that already holds a chat.
 *
 * @param holder - The route that holds it.
 */
export function chatTakenSentence(holder: ChatHolder): string {
  return (
    `Chat '${holder.chatId}' on adapter '${holder.adapterId}' is already bound to agent ` +
    `'${holder.agentId}' (binding ${holder.id}).`
  );
}
