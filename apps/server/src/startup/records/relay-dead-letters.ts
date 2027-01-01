/**
 * What a message the relay could not deliver tells people: the live badge for
 * every one, and an Inbox notice. A message refused because its chat stays on a
 * computer its agent left (spec `space-computer-contract` §9) gets one notice
 * for each chat and sender; every such message stays in the dead letters.
 *
 * @module startup/records/relay-dead-letters
 */
import type { DeadLetterNotice } from '@dorkos/relay';
import { eventFanOut } from '../../services/core/event-fan-out.js';
import {
  chatLeftPayload,
  deadLetterPayload,
} from '../../services/notifications/emitters/dead-letter.js';
import { notify } from '../../services/notifications/notification-service.js';
import { takeChatRefusal } from '../../services/relay/relay-turns/chat-takes-turns.js';

/**
 * Tell of one dead letter.
 *
 * @param notice - The arrival notice.
 * @param agents - A registered agent's name, and the agent a chat runs as.
 */
export function tellOfDeadLetter(
  notice: DeadLetterNotice,
  agents: {
    nameOf: (agentId: string) => string | undefined;
    ofChat: (sessionId: string) => string | undefined;
  }
): void {
  eventFanOut.broadcast('relay_dead_letter', notice);
  const refusal = takeChatRefusal(notice.messageId, notice.fromSubject);
  if (refusal === 'told') return;
  if (!refusal) return void notify('dead-letter.created', deadLetterPayload(notice));
  // A message sent straight to a chat names no agent; the chat's own is the one that left.
  const id = refusal.agentId ?? agents.ofChat(refusal.sessionId);
  const name = id === undefined ? undefined : agents.nameOf(id);
  void notify('dead-letter.created', chatLeftPayload(notice, { id, name }));
}
