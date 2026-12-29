/**
 * Changing a message that waits on a chat, as the capabilities the mount serves on the paths the
 * app always used (DOR-4978):
 *
 * | Capability                       | Path                                                   |
 * | -------------------------------- | ------------------------------------------------------ |
 * | `sessions.update_queued_message` | `PATCH /api/sessions/{sessionId}/queue/{messageId}`      |
 * | `sessions.remove_queued_message` | `DELETE /api/sessions/{sessionId}/queue/{messageId}`     |
 * | `sessions.send_queued_message`   | `POST /api/sessions/{sessionId}/queue/{messageId}/steer` |
 *
 * **The queue belongs to the session, not to a window.** Any window may edit or remove any
 * message on it. The `enqueuedBy` field is there so a window can SAY which chips are its own,
 * never so the server can refuse the others.
 *
 * ## Who may call them
 *
 * The person, and for an edit or a removal the chat's own agent when its turn runs under no
 * limits. In order: the ids, with the session read guard folded in; whether the caller may touch
 * this chat at all; whether it may change what waits there (`turnLaunch.queueRefusal`). Sending
 * another chat's message now is a person's act: an agent pushing another agent's words into a
 * running turn is what it must never offer. A program's key does none of the three.
 *
 * From your network, reworded words run at the runtime's default at most, unless they are the
 * owner's own (`networkTurnHeld`), which is why these declare `handler-rules`.
 *
 * The person's own edit or removal leaves no audit row (`personCallsUnrecorded`); an agent's does,
 * and so does sending one now.
 *
 * The work runs on the computer side and is wired in by the session routes
 * ({@link setQueuedMessageControl}); it answers a refusal as the problem the hand route sent.
 *
 * @module services/core/runtime-doors/chat-turns/queued-message-capabilities
 */
import { z } from 'zod';
import type { Problem } from '@dorkos/shared/problem';
import {
  SessionQueueResponseSchema,
  SteerQueuedChatMessageResponseSchema,
  UpdateQueuedMessageRequestSchema,
  UpdateQueuedMessageResponseSchema,
  type SessionQueueResponse,
  type SteerQueuedChatMessageResponse,
  type UpdateQueuedMessageRequest,
  type UpdateQueuedMessageResponse,
} from '@dorkos/shared/schemas';

import { CapabilityToolError, defineCapability } from '../../capabilities/capability-definition.js';
import type { CapabilityHttpError } from '../../capabilities/declarations/refusal-sentences.js';
import type { CapabilityHandlerContext } from '../../capabilities/index.js';
import type { HttpCallerFacts } from '../../capabilities/context/caller-facts.js';
import { readableChatId } from '../chat-detail-capabilities.js';
import { CHAT_PROBLEM_REBUILDS, chatProblemError } from '../chat-writes/chat-problem-refusal.js';
import { RUNTIME_READ_SENTENCES as SAYS } from '../runtime-read-refusals.js';

/** A refusal, as the problem the hand route sent. */
interface Refused {
  readonly refused: Problem;
}

/** What limits this caller's turns, and which chats it may touch. */
type TurnLaunch = NonNullable<HttpCallerFacts['turnLaunch']>;

/** What the queued message doors ask this computer: the hand routes' bodies. */
export interface QueuedMessageControl {
  /**
   * Whether this caller may read the chat: the session read guard's rule.
   *
   * @param context - Who calls.
   * @param chatId - A chat id that parsed.
   */
  mayReadChat(context: CapabilityHandlerContext, chatId: string): boolean;
  /**
   * Why this caller may not change what waits in this chat, or `undefined` when it may.
   *
   * @param chatId - A chat id that parsed.
   * @param turnLaunch - What limits the caller.
   */
  changeRefusal(chatId: string, turnLaunch: TurnLaunch): Promise<Problem | undefined>;
  /**
   * Reword a waiting message, move it, or both.
   *
   * @param chatId - A chat id that parsed.
   * @param messageId - The waiting message.
   * @param change - The change, already read through its schema.
   * @param held - Whether new words are held to the runtime's default.
   */
  update(
    chatId: string,
    messageId: string,
    change: UpdateQueuedMessageRequest,
    held: boolean
  ): Promise<UpdateQueuedMessageResponse | Refused>;
  /**
   * Take a waiting message off the queue.
   *
   * @param chatId - A chat id that parsed.
   * @param messageId - The waiting message.
   * @param agentName - The agent that asks, by name; absent when the person does.
   */
  remove(
    chatId: string,
    messageId: string,
    agentName: string | undefined
  ): Promise<SessionQueueResponse | Refused>;
  /**
   * Send another chat's waiting message now, or put it first.
   *
   * @param chatId - A chat id that parsed.
   * @param messageId - The waiting message.
   * @param turnLaunch - What limits the caller.
   */
  sendNow(
    chatId: string,
    messageId: string,
    turnLaunch: TurnLaunch
  ): Promise<SteerQueuedChatMessageResponse | Refused>;
}

/** Set by the session routes; absent, every call says chats are not ready yet. */
let control: QueuedMessageControl | undefined;

/**
 * Teach the queued message doors where to act.
 *
 * @param next - The doors' work; `undefined` leaves the calls answering that chats are not ready.
 */
export function setQueuedMessageControl(next: QueuedMessageControl | undefined): void {
  control = next;
}

/** The two ids every door here takes, checked by the handler so a bad one keeps its sentence. */
const IDS = {
  id: z.string().describe('The chat, by its session id.'),
  messageId: z.string().describe('The waiting message.'),
};

/** Both ids checked, the work, and what limits the caller. */
interface OpenQueue {
  readonly chatId: string;
  readonly work: QueuedMessageControl;
  readonly turnLaunch: TurnLaunch;
}

/**
 * The checks every door here makes first: chats are ready, the chat id parses and the caller may
 * read the chat, and a message is named.
 */
function openQueue(
  input: { readonly id: string; readonly messageId: string },
  context: CapabilityHandlerContext
): OpenQueue {
  if (!control) {
    throw new CapabilityToolError({ code: 'TURNS_UNAVAILABLE', error: SAYS.turnsNotReady });
  }
  const chatId = readableChatId(input.id, context, control);
  if (!input.messageId) {
    throw new CapabilityToolError({
      code: 'QUEUED_MESSAGE_ID_INVALID',
      error: 'That message id isn’t valid.',
    });
  }
  const turnLaunch = context.request?.callerFacts?.turnLaunch;
  // Never a call over HTTP: one that cannot say what limits its caller changes nothing.
  if (!turnLaunch) throw new Error('A queued message was asked for with no caller to hold to.');
  return { chatId, work: control, turnLaunch };
}

/** An answer, or the refusal it carries thrown as the hand route's problem. */
function answered<T extends object>(answer: T | Refused): T {
  if ('refused' in answer) throw chatProblemError(answer.refused);
  return answer;
}

/** Why none of these asks for a permission area. */
const AREA_NOTE = 'the chat’s own bars decide; an agent changes only its own chat’s queue';

/** What an id that does not parse answers. */
const BAD_IDS: CapabilityHttpError = {
  description: '`invalid_request`: an id or the body is not valid.',
  says: {
    QUEUED_MESSAGE_ID_INVALID: { code: 'invalid_request', detail: 'That message id isn’t valid.' },
  },
};

/** No such chat for this caller, or no such message on its queue. */
const NOT_THERE: CapabilityHttpError = {
  description:
    '`session_not_found`: no such chat, or an agent caller may not read it; ' +
    '`queued_message_not_found`: no such message on this queue (sent, removed, or never here).',
};

/** A fault nobody expected. */
const FAILED: CapabilityHttpError = {
  description: '`internal_error`: something failed. The server log says why.',
};

/** Who a change to a waiting message is refused for. */
const NOT_YOURS_TO_CHANGE: CapabilityHttpError = {
  description:
    '`person_only`: a program’s key; `desk_not_own`: not your chat; `forbidden`: not the ' +
    'person or the chat’s own agent, or an agent whose turn is under limits.',
  rebuilds: CHAT_PROBLEM_REBUILDS,
};

/** The queued message doors, for the turn controls' domain. */
export const queuedMessageCapabilities = [
  defineCapability({
    id: 'sessions.update_queued_message',
    title: 'Edit or move a waiting message',
    description:
      "Changes a waiting message's words, its place in the queue, or both. A move names " +
      'another message to land before or after rather than an index, because an index changes ' +
      'whenever anybody else edits the queue. Any window the person has open may edit any ' +
      'message, but one another chat sent may be moved, never reworded (409).',
    tier: 'act',
    area: null,
    areaNote: AREA_NOTE,
    network: 'handler-rules',
    personCallsUnrecorded: true,
    // As sent: read through `UpdateQueuedMessageRequestSchema` after the chat checks.
    input: z.object({ ...IDS, change: z.unknown().optional() }),
    httpBody: UpdateQueuedMessageRequestSchema,
    output: UpdateQueuedMessageResponseSchema,
    surfaces: {
      http: {
        method: 'patch',
        path: '/api/sessions/{sessionId}/queue/{messageId}',
        stability: 'stable',
        params: { sessionId: 'id' },
        bodyField: 'change',
        callerFacts: ['turnLaunch'],
      },
    },
    httpErrors: {
      400: BAD_IDS,
      403: NOT_YOURS_TO_CHANGE,
      404: NOT_THERE,
      409: {
        description:
          '`conflict`: another chat’s words, or an installed command’s; ' +
          '`queued_message_launching`: the message is already being sent.',
      },
      500: FAILED,
    },
    invoke: async (_deps, input, context) => {
      const { chatId, work, turnLaunch } = openQueue(input, context);
      const refused = await work.changeRefusal(chatId, turnLaunch);
      if (refused) throw chatProblemError(refused);
      const change = UpdateQueuedMessageRequestSchema.parse(input.change ?? {});
      const held = change.content !== undefined && context.request?.networkTurnHeld !== false;
      return answered(await work.update(chatId, input.messageId, change, held));
    },
  }),
  defineCapability({
    id: 'sessions.remove_queued_message',
    title: 'Remove a waiting message',
    description:
      'Takes a waiting message off the queue; it will not run. A message another chat sent is ' +
      'marked not delivered, naming who removed it, so its sender sees why.',
    tier: 'act',
    area: null,
    areaNote: AREA_NOTE,
    network: 'handler-rules',
    personCallsUnrecorded: true,
    input: z.object(IDS),
    output: SessionQueueResponseSchema,
    surfaces: {
      http: {
        method: 'delete',
        path: '/api/sessions/{sessionId}/queue/{messageId}',
        stability: 'stable',
        params: { sessionId: 'id' },
        callerFacts: ['turnLaunch'],
      },
    },
    httpErrors: {
      400: BAD_IDS,
      403: NOT_YOURS_TO_CHANGE,
      404: NOT_THERE,
      409: {
        description: '`queued_message_launching`: the message is already being sent.',
      },
      500: FAILED,
    },
    invoke: async (_deps, input, context) => {
      const { chatId, work, turnLaunch } = openQueue(input, context);
      const refused = await work.changeRefusal(chatId, turnLaunch);
      if (refused) throw chatProblemError(refused);
      return answered(
        await work.remove(chatId, input.messageId, context.identity?.displayName || undefined)
      );
    },
  }),
  defineCapability({
    id: 'sessions.send_queued_message',
    title: 'Send a queued agent message now',
    description:
      "Joins another chat's queued message to the running turn when every sender may join " +
      'that turn: the turn already runs no looser than each sender and carries its marks. ' +
      "Otherwise it moves the row to the front so it runs next, at the senders' own level. " +
      'The model still reads the fenced message. A person in the app only; an agent is refused.',
    tier: 'act',
    area: null,
    areaNote: 'a person’s alone: an agent is refused',
    network: 'handler-rules',
    input: z.object(IDS),
    output: SteerQueuedChatMessageResponseSchema,
    surfaces: {
      http: {
        method: 'post',
        path: '/api/sessions/{sessionId}/queue/{messageId}/steer',
        stability: 'stable',
        params: { sessionId: 'id' },
        callerFacts: ['turnLaunch'],
      },
    },
    httpErrors: {
      400: BAD_IDS,
      403: {
        description: '`person_only`: not a person in the app; `desk_not_own`: not your chat.',
        rebuilds: CHAT_PROBLEM_REBUILDS,
        says: {
          SEND_NOW_PERSON_ONLY: {
            code: 'person_only',
            detail: 'Only a person in the DorkOS app can send another chat’s message now.',
          },
        },
      },
      404: NOT_THERE,
      409: {
        description:
          '`conflict`: the message is not from another chat; `queued_message_launching`: it is ' +
          'already starting.',
      },
      500: FAILED,
    },
    invoke: async (_deps, input, context) => {
      const { chatId, work, turnLaunch } = openQueue(input, context);
      if (context.request?.clearsAgentBar !== true) {
        throw new CapabilityToolError({
          code: 'SEND_NOW_PERSON_ONLY',
          error: 'Only a person in the DorkOS app can send another chat’s message now.',
        });
      }
      return answered(await work.sendNow(chatId, input.messageId, turnLaunch));
    },
  }),
];
