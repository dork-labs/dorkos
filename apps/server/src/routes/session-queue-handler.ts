/**
 * What the queued message doors on the capability mount do on this computer
 * (`runtime-doors/chat-turns/queued-message-capabilities.ts`, spec `persistent-session-runtime`
 * §3.3): edit a waiting message, remove one, or send another chat's row now, over what
 * `dispatchMessage` accepted. Each answers a refusal as the problem its hand route sent.
 *
 * @module routes/session-queue-handler
 */
import type { MeshCore } from '@dorkos/mesh';
import { problemBody } from '@dorkos/http-kit';
import type { QueuedMessageControl } from '../services/core/runtime-doors/chat-turns/queued-message-capabilities.js';
import {
  noteRemovedBeforeDelivery,
  queuedChatRecordsOf,
  steerQueuedChatMessage,
} from '../services/conversations/chat-messages/queued/queued-chat-actions.js';
import {
  cancelQueuedMessage,
  editQueuedMessage,
  listQueuedMessages,
} from '../services/session/index.js';
import { isQueuedMessageSteering } from '../services/session/message-dispatcher/state.js';
import { asksForHelpers } from '../services/session/message-dispatcher/held-to-default.js';
import { runtimeRegistry } from '../services/core/runtime-registry.js';
import { chainAnswered } from './chat-work-answer.js';

/** An id this queue does not have. */
const notQueued = () => ({ refused: problemBody('queued_message_not_found') });
/** A message already on its way: into the running turn, or to another computer. */
const alreadyStarting = () => ({ refused: problemBody('queued_message_launching') });
/** A refusal of the place rule (DOR-3644 S1), by its sentence. */
const placeRefused = (detail: string) => problemBody('desk_not_own', { detail, status: 403 });
/** A change this message cannot take. */
const conflict = (detail: string) => ({ refused: problemBody('conflict', { detail }) });

/** The queue's path, for the log of a fault. */
const QUEUE_PATH = '/api/sessions/:id/queue/:messageId';

/**
 * Build the work behind the queued message doors.
 *
 * @param meshCore - Mesh, which lists the registered homes.
 * @param mayReadChat - The session read guard's rule.
 */
export function queuedMessageControl(
  meshCore: MeshCore | undefined,
  mayReadChat: QueuedMessageControl['mayReadChat']
): QueuedMessageControl {
  return {
    mayReadChat,
    // A waiting message runs as its chat's agent, so only a caller who could post into that chat
    // may reword, move or remove it (DOR-3644 S1), and none whose turns carry limits (DOR-5039).
    async changeRefusal(chatId, turnLaunch) {
      const checked = await chainAnswered('PATCH', QUEUE_PATH, async () => {
        const place = await turnLaunch.placeRefusal(meshCore, chatId);
        if (place) return { refused: placeRefused(place.message) };
        const limited = turnLaunch.queueRefusal();
        return { refused: limited ? problemBody('forbidden', { detail: limited }) : undefined };
      });
      return checked.refused;
    },
    update: (chatId, messageId, { content, move }, held) =>
      chainAnswered('PATCH', QUEUE_PATH, async () => {
        // An edit replaces the words but cannot set the original start's
        // limits. Refuse before either the edit or its accompanying move.
        if (content !== undefined && asksForHelpers(content)) {
          const owner = await runtimeRegistry.resolveSessionRuntime(chatId, { allowUnbound: true });
          if (!owner.bound || owner.type === 'codex') {
            return conflict('Send /codex-helpers as a new message to protect setup folders.');
          }
        }
        const message = editQueuedMessage(chatId, messageId, {
          ...(content !== undefined ? { content } : {}),
          ...(move !== undefined ? { move } : {}),
          // Words reworded from the network run at the runtime's default at most, unless they
          // are the owner's own (DOR-3037, DOR-3242).
          ...(held ? { holdToDefault: true } : {}),
        });
        // A queued installed command runs as chosen or not at all (DOR-4440).
        if (message === 'package-command') {
          return conflict('Remove this message and choose the command again.');
        }
        if (message === 'not-yours') {
          return conflict(
            'Another chat sent this message. It can be moved or removed, not reworded.'
          );
        }
        // Sent to another computer as it was: the edit came too late (W18).
        if (message === 'launching') return alreadyStarting();
        // Covers both "no such message on this queue" and "the move named an anchor
        // that is not on it" — from the caller's side those are one thing: an id
        // this queue does not have.
        if (!message) return notQueued();
        return { message, queue: listQueuedMessages(chatId) };
      }),
    remove: (chatId, messageId, agentName) =>
      chainAnswered('DELETE', QUEUE_PATH, async () => {
        // Being sent into the running turn right now (Send now): it is on its way.
        if (isQueuedMessageSteering(messageId)) return alreadyStarting();
        // Another chat's message: read before it goes, so its sender can be told
        // by name who took it off (DOR-3060).
        const fromChats = queuedChatRecordsOf(chatId, messageId);
        const removed = cancelQueuedMessage(chatId, messageId);
        if (removed === 'launching') return alreadyStarting();
        if (!removed) return notQueued();
        noteRemovedBeforeDelivery(fromChats, agentName);
        return { queue: listQueuedMessages(chatId) };
      }),
    sendNow: (chatId, messageId, turnLaunch) =>
      chainAnswered('POST', `${QUEUE_PATH}/steer`, async () => {
        const place = await turnLaunch.placeRefusal(meshCore, chatId);
        if (place) return { refused: placeRefused(place.message) };
        const result = await steerQueuedChatMessage(chatId, messageId);
        if (result.outcome === 'steered' || result.outcome === 'moved-to-front') return result;
        if (result.outcome === 'not-found') return notQueued();
        if (result.outcome === 'not-chat-row') {
          return conflict(
            'Only a message from another chat can be sent now. Move your own instead.'
          );
        }
        return alreadyStarting();
      }),
  };
}
