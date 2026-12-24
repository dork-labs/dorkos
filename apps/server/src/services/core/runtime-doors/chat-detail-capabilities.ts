/**
 * Two reads an app window asks about one chat, as capabilities the mount
 * serves on the paths the app always used (DOR-4978):
 *
 * | Capability                   | Path                                              |
 * | ---------------------------- | ------------------------------------------------- |
 * | `sessions.get_chat_activity` | `GET /api/sessions/{sessionId}/chat-messages`     |
 * | `sessions.get_limit_history` | `GET /api/sessions/{sessionId}/limit-history`     |
 *
 * ## Who may call them: exactly the hand routes' callers
 *
 * The hand routes asked nothing of the caller beyond the session read guard
 * (`routes/session-read-guard.ts`), which runs in front of every hand route
 * under `/api/sessions/:id` and never in front of a path the mount serves. So
 * each call folds the guard in, as `sessions.report_stream_health` does: a chat
 * id that does not parse is refused first, then an agent gets
 * `session_not_found` for a chat it may not read, the same answer as a chat
 * that does not exist. The app, a person's own key and an agent that may read
 * the chat all reach them.
 *
 * Both observe, so a sign-in on your network reads them as it read the hand
 * routes. No MCP surface.
 *
 * `POST /api/sessions/{sessionId}/reload-plugins` stays a hand route: it acts,
 * a network sign-in reaches it, and its network reach has no signed row in
 * `http/hand-routes/network-reach.baseline.json` yet (DOR-5521 moves it).
 *
 * The work runs on the computer side and is wired in by the session routes
 * ({@link setChatDetailControl}), so this front-door module imports no runtime
 * or session code. They refuse with the hand routes' codes and sentences, kept
 * in `runtime-read-refusals.ts`.
 *
 * @module services/core/runtime-doors/chat-detail-capabilities
 */
import { z } from 'zod';
import {
  ChatActivityResponseSchema,
  type ChatActivityResponse,
} from '@dorkos/shared/chat-messages';
import {
  LimitHistoryResponseSchema,
  type LimitHistoryResponse,
} from '@dorkos/shared/account-usage';

import {
  CapabilityToolError,
  defineCapability,
  type CapabilityDefinition,
} from '../capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../capabilities/index.js';
import {
  RUNTIME_READ_SENTENCES as SAYS,
  runtimeNotAvailableSentence,
} from './runtime-read-refusals.js';

/**
 * Why a chat read did not answer, as the hand route and the chain's error
 * answer (`middleware/error-handler.ts`) told the cases apart. `runtime-gone` names the runtime the chat is pinned to.
 */
export type ChatDetailRefusal =
  | { readonly refused: 'ambiguous' }
  | { readonly refused: 'history-unavailable' }
  | { readonly refused: 'runtime-gone'; readonly runtime: string }
  | { readonly refused: 'outside-boundary' }
  | { readonly refused: 'null-byte' }
  | { readonly refused: 'folder-unreadable' }
  | { readonly refused: 'unknown-chat' }
  | { readonly refused: 'history-failed' };

/** What the chat detail doors ask this computer: the hand routes' bodies. */
export interface ChatDetailControl {
  /**
   * Whether this caller may read the chat: the session read guard's rule.
   *
   * @param context - Who calls.
   * @param chatId - A chat id that parsed.
   */
  mayReadChat(context: CapabilityHandlerContext, chatId: string): boolean;
  /**
   * What the chat sent other chats, and when another chat stopped it.
   *
   * @param chatId - A chat id that parsed.
   */
  chatActivity(chatId: string): Promise<ChatActivityResponse>;
  /**
   * How the chat got past its recent usage limits.
   *
   * @param chatId - A chat id that parsed.
   * @param cwd - The folder the caller named, if any.
   */
  limitHistory(
    chatId: string,
    cwd: string | undefined
  ): Promise<LimitHistoryResponse | ChatDetailRefusal>;
}

/** Set by the session routes; absent, every call says chats are not ready yet. */
let control: ChatDetailControl | undefined;

/**
 * Teach the chat detail doors where to act.
 *
 * @param next - The doors' work; `undefined` leaves the calls answering that chats are not ready.
 */
export function setChatDetailControl(next: ChatDetailControl | undefined): void {
  control = next;
}

/** The work, or the refusal for a server that has not wired it. */
function controlOf(): ChatDetailControl {
  if (!control) {
    throw new CapabilityToolError({ code: 'TURNS_UNAVAILABLE', error: SAYS.turnsNotReady });
  }
  return control;
}

/** UUIDs, as `parseSessionId` (`lib/route-utils.ts`) accepts them for the hand routes. */
const UUID = z.string().uuid();

/**
 * The chat id, once it parses and the caller may read the chat: the hand
 * routes' id check, then the session read guard. This domain's other chat reads use it too.
 *
 * @param raw - The id from the path.
 * @param context - Who calls.
 * @param work - The session read guard's rule (see {@link ChatDetailControl}).
 * @throws `CHAT_ID_INVALID` for an id that does not parse, and
 *   `SESSION_NOT_FOUND` for a chat this caller may not read.
 */
export function readableChatId(
  raw: string,
  context: CapabilityHandlerContext,
  work: Pick<ChatDetailControl, 'mayReadChat'>
): string {
  const parsed = UUID.safeParse(raw);
  if (!parsed.success) {
    throw new CapabilityToolError({ code: 'CHAT_ID_INVALID', error: SAYS.invalidChatId });
  }
  if (!work.mayReadChat(context, parsed.data)) {
    throw new CapabilityToolError({ code: 'SESSION_NOT_FOUND', error: 'No chat with that id.' });
  }
  return parsed.data;
}

/**
 * Each refusal's tool code and sentence (`runtime-read-refusals.ts`), for this
 * domain's other chat reads too (`chat-read-capabilities.ts`).
 *
 * @param refusal - Why the chat read did not answer.
 */
export function chatDetailRefusalError(refusal: ChatDetailRefusal): CapabilityToolError {
  const [code, error] = ((): [string, string] => {
    switch (refusal.refused) {
      case 'ambiguous':
        return ['CHAT_ID_AMBIGUOUS', SAYS.chatAmbiguous];
      case 'history-unavailable':
        return ['CHAT_HISTORY_UNAVAILABLE', SAYS.chatHistoryUnavailable];
      case 'runtime-gone':
        return ['CHAT_RUNTIME_NOT_AVAILABLE', runtimeNotAvailableSentence(refusal.runtime)];
      case 'outside-boundary':
        return ['CHAT_OUTSIDE_BOUNDARY', SAYS.chatOutsideBoundary];
      case 'null-byte':
        // The boundary's own codes and words (`directory/path-refusal.ts`).
        return ['PATH_NULL_BYTE', 'That path has a character paths can’t hold.'];
      case 'folder-unreadable':
        return ['FOLDER_NOT_READABLE', 'DorkOS isn’t allowed to read that folder.'];
      case 'unknown-chat':
        return ['SESSION_NOT_FOUND', 'No chat with that id.'];
      case 'history-failed':
        return ['LIMIT_HISTORY_FAILED', SAYS.limitHistoryFailed];
    }
  })();
  return new CapabilityToolError({ code, error });
}

/** Whether a control answer is a refusal rather than a body. */
function isRefusal(answer: object): answer is ChatDetailRefusal {
  return 'refused' in answer;
}

/** The chat id the path carries, checked by the handler so a bad one keeps its sentence. */
const ChatIdSchema = z.string().describe('The chat, by its session id.');

/** The path every chat detail door shares, with its one segment. */
function chatPath(tail: string): { path: string; params: { sessionId: string } } {
  return { path: `/api/sessions/{sessionId}/${tail}`, params: { sessionId: 'id' } };
}

/** The 400 and 404 every chat detail door answers. */
const CHAT_ERRORS = {
  400: { description: '`invalid_request`: the chat id is not valid.' },
  404: {
    description: '`session_not_found`: no such chat, or an agent caller may not read it.',
  },
} as const;

/** The chat detail doors on the capability mount, joined to the window doors' domain. */
export const chatDetailCapabilities: readonly CapabilityDefinition[] = [
  defineCapability({
    id: 'sessions.get_chat_activity',
    title: 'Read what a chat sent other chats, and who stopped it',
    description:
      'The messages this chat sent other chats with `chat_send` or `session_start`, with ' +
      'where each one is now (queued, working, delivered, replied, failed), and the times ' +
      'another chat stopped this one with `chat_stop`. The app re-reads it whenever the ' +
      'chat’s event stream carries a `chat_activity` event. An agent reads only a chat it ' +
      'may read.',
    tier: 'observe',
    area: null,
    areaNote: 'reading a chat an agent may read is the point',
    input: z.object({ id: ChatIdSchema }),
    output: ChatActivityResponseSchema,
    surfaces: { http: { method: 'get', ...chatPath('chat-messages'), stability: 'stable' } },
    httpErrors: CHAT_ERRORS,
    invoke: async (_deps, input, context) => {
      const work = controlOf();
      return work.chatActivity(readableChatId(input.id, context, work));
    },
  }),
  defineCapability({
    id: 'sessions.get_limit_history',
    title: 'Read how a chat got past its usage limits',
    description:
      'The most recent usage-limit episodes that ended, at most 20, oldest first: what ran ' +
      'out and when, and whether the work moved to another chat (`moved`, with where it ' +
      'went) or the chat resumed after the reset, on another model, or before the reset. A ' +
      'limit still in effect is not listed; the chat’s status carries it. `cwd` names the ' +
      'chat’s folder when the server cannot place it. An agent reads only a chat it may read.',
    tier: 'observe',
    area: null,
    areaNote: 'reading a chat an agent may read is the point',
    input: z.object({
      id: ChatIdSchema,
      cwd: z.string().optional().describe('The chat’s folder, when the server cannot place it.'),
    }),
    output: LimitHistoryResponseSchema,
    surfaces: { http: { method: 'get', ...chatPath('limit-history'), stability: 'stable' } },
    httpErrors: {
      ...CHAT_ERRORS,
      403: {
        description:
          '`outside_boundary`: the chat’s folder is outside the ones DorkOS may use, or ' +
          '`forbidden`: DorkOS may not read it.',
      },
      404: {
        description:
          '`session_not_found`: no chat with this id is known here, or an agent caller may ' +
          'not read it.',
      },
    },
    invoke: async (_deps, input, context) => {
      const work = controlOf();
      const chatId = readableChatId(input.id, context, work);
      const answer = await work.limitHistory(chatId, input.cwd || undefined);
      if (isRefusal(answer)) throw chatDetailRefusalError(answer);
      return answer;
    },
  }),
];
