/**
 * The HTTP surface of a session's message queue (spec
 * `persistent-session-runtime` §3.3, task 2.4).
 *
 * Three routes over what {@link dispatchMessage} accepted: edit a waiting
 * message, remove one, or send another chat's row now. Reading the queue is a
 * capability the mount serves (`sessions.queue`). They live here
 * rather than in `routes/sessions.ts` to keep that file under the size rule,
 * mirroring `session-ui-action-handler.ts`.
 *
 * **The queue belongs to the session, not to a window.** Any client may edit or
 * remove any message on it — that is the point of moving the queue off the
 * client (ADR-0104's local FIFO was invisible to a second window). The
 * `enqueuedBy` field is there so a window can SAY which chips are its own, never
 * so the server can refuse the others.
 *
 * @module routes/session-queue-handler
 */
import type { Context, Hono } from 'hono';
import { UpdateQueuedMessageRequestSchema } from '@dorkos/shared/schemas';
import type { ApiEnv } from '../http/api-chain.js';
import { problem, readJsonBody, validationProblem } from '@dorkos/http-kit';
import { honoRequestFacts } from '../http/request-facts.js';
import { networkTurnHeld } from '../services/core/auth/sessions/network-turn-ceiling.js';
import {
  cancelQueuedMessage,
  editQueuedMessage,
  listQueuedMessages,
} from '../services/session/index.js';
import type { MeshCore } from '@dorkos/mesh';
import { parseSessionId } from '../lib/route-utils.js';
import { invalidSessionId } from './session-route-replies.js';
import { chatPlaceRefusal, limitedTurnQueueRefusal } from './session-launcher.js';
import {
  noteRemovedByPerson,
  queuedChatRecordsOf,
  steerQueuedChatMessage,
} from '../services/conversations/chat-messages/queued/queued-chat-actions.js';
import { clearsTheAgentBar } from '../lib/caller-authority.js';
import { isQueuedMessageSteering } from '../services/session/message-dispatcher/state.js';

/** A message id that is empty. */
const invalidMessageId = (c: Context) =>
  problem(c, 'invalid_request', { detail: 'That message id isn’t valid.' });
/** An id this queue does not have. */
const notQueued = (c: Context) => problem(c, 'queued_message_not_found');
/** A message already on its way: into the running turn, or to another computer. */
const alreadyStarting = (c: Context) => problem(c, 'queued_message_launching');
/** A refusal of the place rule (DOR-3644 S1), by its sentence. */
const placeRefused = (c: Context, detail: string) =>
  problem(c, 'desk_not_own', { detail, status: 403 });

/** Read the `messageId` path param: an empty one is refused rather than guessed at. */
function parseMessageId(raw: string | undefined): string | undefined {
  return raw ? raw : undefined;
}

/**
 * `PATCH /api/sessions/:id/queue/:messageId` — change a waiting message's words,
 * its place in the queue, or both.
 *
 * A move names another message to land before or after rather than an index:
 * indices mean different things to two windows editing one queue, which is
 * exactly the situation this surface is for.
 *
 * @param meshCore - Mesh, which lists the registered homes.
 */
function sessionQueueUpdateHandler(meshCore: MeshCore | undefined) {
  return async (c: Context<ApiEnv>): Promise<Response> => {
    const sessionId = parseSessionId(c.req.param('id'));
    if (!sessionId) return invalidSessionId(c);
    const messageId = parseMessageId(c.req.param('messageId'));
    if (!messageId) return invalidMessageId(c);
    // A waiting message runs as its chat's agent, so only a caller who could post
    // into that chat may reword or move it (DOR-3644 S1).
    const facts = honoRequestFacts(c);
    const refused = await chatPlaceRefusal(facts, meshCore, sessionId);
    if (refused) return placeRefused(c, refused.message);
    const limited = limitedTurnQueueRefusal(facts);
    if (limited) return problem(c, 'forbidden', { detail: limited });
    // An empty body is answered with the same 400 as a malformed one.
    const parsed = UpdateQueuedMessageRequestSchema.safeParse(readJsonBody(c));
    if (!parsed.success) return validationProblem(c, parsed.error);
    const { content, move } = parsed.data;
    const message = editQueuedMessage(sessionId, messageId, {
      ...(content !== undefined ? { content } : {}),
      ...(move !== undefined ? { move } : {}),
      // Words reworded from the network run at the runtime's default at most, unless they
      // are the owner's own (DOR-3037, DOR-3242).
      ...(content !== undefined && networkTurnHeld(honoRequestFacts(c))
        ? { holdToDefault: true }
        : {}),
    });
    // A queued installed command runs as chosen or not at all (DOR-4440).
    if (message === 'package-command') {
      return problem(c, 'conflict', {
        detail: 'Remove this message and choose the command again.',
      });
    }
    if (message === 'not-yours') {
      return problem(c, 'conflict', {
        detail: 'Another chat sent this message. It can be moved or removed, not reworded.',
      });
    }
    // Sent to another computer as it was: the edit came too late (W18).
    if (message === 'launching') return alreadyStarting(c);
    // Covers both "no such message on this queue" and "the move named an anchor
    // that is not on it" — from the caller's side those are one thing: an id
    // this queue does not have.
    if (!message) return notQueued(c);
    return c.json({ message, queue: listQueuedMessages(sessionId) });
  };
}

/**
 * `DELETE /api/sessions/:id/queue/:messageId` — take a waiting message off the
 * queue. Its pending dispatch goes with it, so a removed message does not run
 * later.
 *
 * @param meshCore - Mesh, which lists the registered homes.
 */
function sessionQueueRemoveHandler(meshCore: MeshCore | undefined) {
  return async (c: Context<ApiEnv>): Promise<Response> => {
    const sessionId = parseSessionId(c.req.param('id'));
    if (!sessionId) return invalidSessionId(c);
    const messageId = parseMessageId(c.req.param('messageId'));
    if (!messageId) return invalidMessageId(c);
    // Removing a person's waiting message from another agent's chat is that chat's
    // business, not a stranger's (DOR-3644 S1).
    const facts = honoRequestFacts(c);
    const refused = await chatPlaceRefusal(facts, meshCore, sessionId);
    if (refused) return placeRefused(c, refused.message);
    const limited = limitedTurnQueueRefusal(facts);
    if (limited) return problem(c, 'forbidden', { detail: limited });
    // Being sent into the running turn right now (Send now): it is on its way.
    if (isQueuedMessageSteering(messageId)) return alreadyStarting(c);
    // Another chat's message: read before it goes, so its sender can be told
    // by name who took it off (DOR-3060).
    const fromChats = queuedChatRecordsOf(sessionId, messageId);
    const removed = cancelQueuedMessage(sessionId, messageId);
    if (removed === 'launching') return alreadyStarting(c);
    if (!removed) return notQueued(c);
    noteRemovedByPerson(fromChats);
    return c.json({ queue: listQueuedMessages(sessionId) });
  };
}

/**
 * `POST /api/sessions/:id/queue/:messageId/steer` — send another chat's
 * waiting message now, or put it first when it cannot safely join the live
 * turn.
 *
 * @param meshCore - Mesh, which lists the registered homes.
 */
function sessionQueueSteerHandler(meshCore: MeshCore | undefined) {
  return async (c: Context<ApiEnv>): Promise<Response> => {
    const sessionId = parseSessionId(c.req.param('id'));
    if (!sessionId) return invalidSessionId(c);
    const messageId = parseMessageId(c.req.param('messageId'));
    if (!messageId) return invalidMessageId(c);
    // A person's act: an agent pushing another agent's words into a running
    // turn is the laundering this route must never offer.
    if (!clearsTheAgentBar(honoRequestFacts(c))) {
      return problem(c, 'person_only', {
        detail: 'Only a person in the DorkOS app can send another chat’s message now.',
      });
    }
    const refused = await chatPlaceRefusal(honoRequestFacts(c), meshCore, sessionId);
    if (refused) return placeRefused(c, refused.message);
    const result = await steerQueuedChatMessage(sessionId, messageId);
    if (result.outcome === 'not-found') return notQueued(c);
    if (result.outcome === 'not-chat-row') {
      return problem(c, 'conflict', {
        detail: 'Only a message from another chat can be sent now. Move your own instead.',
      });
    }
    if (result.outcome === 'launching') return alreadyStarting(c);
    return c.json(result);
  };
}

/**
 * Register the hand routes that change a session's durable message queue.
 *
 * @param router - The session router mounted at `/api/sessions`.
 * @param meshCore - Mesh, which lists the registered homes.
 */
export function registerSessionQueueRoutes(
  router: Hono<ApiEnv>,
  meshCore: MeshCore | undefined
): void {
  router.patch('/:id/queue/:messageId', sessionQueueUpdateHandler(meshCore));
  router.delete('/:id/queue/:messageId', sessionQueueRemoveHandler(meshCore));
  router.post('/:id/queue/:messageId/steer', sessionQueueSteerHandler(meshCore));
}
