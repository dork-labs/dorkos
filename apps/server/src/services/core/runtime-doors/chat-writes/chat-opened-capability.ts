/**
 * That an app window opened a chat, as a capability the mount serves on the path the app always
 * used (DOR-4978): `sessions.mark_opened`, `POST /api/sessions/{sessionId}/opened`.
 *
 * ## Who may call it: exactly the hand route's callers
 *
 * The hand route asked nothing of the caller beyond the session read guard
 * (`routes/session-read-guard.ts`), so the call folds it in, as the other chat doors do. A key
 * held to its own chats gets `session_not_found` for any other id, one that does not parse
 * included. For everyone else an id that does not parse is refused first, then an agent gets
 * `session_not_found` for a chat it may not read.
 *
 * What it learns of the caller comes from the real request, never the input. An open is saved
 * only for a person at the app (`personAtTheApp`); an agent, or a key at Full autonomy, gets the
 * same empty answer and nothing is saved. A key at any other level is refused.
 *
 * A sign-in on your network may send it, as on the hand route. An `observe` action is open to the
 * network with no mode declared, and its row in `http/hand-routes/network-reach.baseline.json`
 * says `observe`. No MCP surface.
 *
 * The work runs on the computer side and is wired in by the session routes
 * ({@link setChatOpenedControl}), so this front-door module imports no runtime or session code.
 *
 * @module services/core/runtime-doors/chat-writes/chat-opened-capability
 */
import { z } from 'zod';
import type { Problem } from '@dorkos/shared/problem';

import {
  CapabilityToolError,
  defineCapability,
  type CapabilityDefinition,
} from '../../capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../../capabilities/index.js';
import { readableChatId } from '../chat-detail-capabilities.js';
import { CHAT_PROBLEM_REBUILDS, chatProblemError } from './chat-problem-refusal.js';
import { RUNTIME_READ_SENTENCES as SAYS } from '../runtime-read-refusals.js';

/** What the open asks this computer: the hand route's body. */
export interface ChatOpenedControl {
  /**
   * Whether this caller may read the chat: the session read guard's rule.
   *
   * @param context - Who calls.
   * @param chatId - A chat id that parsed.
   */
  mayReadChat(context: CapabilityHandlerContext, chatId: string): boolean;
  /**
   * Save that the person opened the chat just now. Never throws: a failure is logged there and
   * answered as a problem.
   *
   * @param chatId - A chat id that parsed.
   */
  recordOpened(chatId: string): Promise<Problem | undefined>;
}

/** Set by the session routes; absent, the call says chats are not ready yet. */
let control: ChatOpenedControl | undefined;

/**
 * Teach the open where to act.
 *
 * @param next - The work; `undefined` leaves the call answering that chats are not ready.
 */
export function setChatOpenedControl(next: ChatOpenedControl | undefined): void {
  control = next;
}

/** The work, or the refusal for a server that has not wired it. */
function controlOf(): ChatOpenedControl {
  if (!control) {
    throw new CapabilityToolError({ code: 'TURNS_UNAVAILABLE', error: SAYS.turnsNotReady });
  }
  return control;
}

/** The chat id the path carries, checked by the handler so a bad one keeps its sentence. */
const ChatIdSchema = z.string().describe('The chat, by its session id.');

/** The open on the capability mount, joined to the window doors' domain. */
export const markChatOpenedCapability: CapabilityDefinition = defineCapability({
  id: 'sessions.mark_opened',
  title: 'Mark a chat opened by you',
  description:
    'Called by the app each time its chat page shows a chat, so the chat carries ' +
    '`lastTouchedByYouAt` on every device (spec `your-activity-first` D3). Recorded only for ' +
    'a person at the app: no `X-DorkOS-Agent` header, an `X-Client-Id` header, and with login ' +
    'on, a browser sign-in rather than an API key. An API key needs Full autonomy to call it. ' +
    'Any other caller gets the same `204` and nothing is recorded. Takes no body.',
  // `observe` although it writes: it saves only when a person last opened a chat, and gives no
  // power. So the app's own calls, one each time a chat is shown, are not recorded as actions.
  tier: 'observe',
  area: null,
  areaNote: 'what the app’s own window reports about a chat it shows',
  input: z.object({ id: ChatIdSchema }),
  output: z.null(),
  surfaces: {
    http: {
      method: 'post',
      path: '/api/sessions/{sessionId}/opened',
      params: { sessionId: 'id' },
      success: 204,
      callerFacts: ['personAtTheApp'],
      stability: 'internal',
    },
  },
  httpErrors: {
    400: { description: '`invalid_request`: the id is not a chat id.' },
    404: { description: '`session_not_found`: an agent caller may not read this chat.' },
    409: { description: '`conflict`: the chat id matches more than one chat.' },
    500: {
      description: '`internal_error`: the open wasn’t recorded. The server log says why.',
      rebuilds: CHAT_PROBLEM_REBUILDS,
    },
    503: {
      description:
        '`runtime_not_available`: the chat’s program isn’t running here; ' +
        '`temporarily_unavailable`: chats can’t be read right now.',
    },
  },
  invoke: async (_deps, input, context) => {
    const work = controlOf();
    const chatId = readableChatId(input.id, context, work);
    if (context.request?.callerFacts?.personAtTheApp !== true) return null;
    const refused = await work.recordOpened(chatId);
    if (refused) throw chatProblemError(refused);
    return null;
  },
});
