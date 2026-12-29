/**
 * A click on a widget an agent put in its chat, as the capability the mount serves on
 * `POST /api/sessions/{sessionId}/ui-action` (spec `gen-ui-tier1` §3, DOR-4978).
 *
 * A click starts a fresh turn, saved once per click and never run late; how is in
 * `routes/session-ui-action-handler.ts`, which the session routes wire in
 * ({@link setWidgetActionControl}).
 *
 * ## Who may call it
 *
 * Whoever may read the chat, with the session read guard folded in. An app window whose person
 * has no session yet is asked for one first, exactly as a message asks (DOR-3330, DOR-5071). A
 * key needs Full autonomy.
 *
 * The chat, and any folder the click names, meet the place rule a typed message meets
 * (`turnLaunch.placeRefusal`), so a caller it refuses starts nothing.
 *
 * The turn is held as the same caller's typed message is (`turnLaunch.launchOf`): a key's level,
 * the marks of an agent's running turn, the runtime's default at most from your network, and the
 * same for one in a Direct chat that nobody proved.
 *
 * @module services/core/runtime-doors/chat-turns/widget-action-capability
 */
import { z } from 'zod';
import type { Problem } from '@dorkos/shared/problem';
import {
  SessionTriggerResponseSchema,
  UiActionRequestSchema,
  type SessionTriggerResponse,
  type UiActionRequest,
} from '@dorkos/shared/schemas';

import { CapabilityToolError, defineCapability } from '../../capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../../capabilities/index.js';
import type { HttpCallerFacts } from '../../capabilities/context/caller-facts.js';
import { readableChatId } from '../chat-detail-capabilities.js';
import { CHAT_PROBLEM_REBUILDS, chatProblemError } from '../chat-writes/chat-problem-refusal.js';
import { RUNTIME_READ_SENTENCES as SAYS } from '../runtime-read-refusals.js';

/** What the click asks this computer: the hand route's body. */
export interface WidgetActionControl {
  /**
   * Whether this caller may read the chat: the session read guard's rule.
   *
   * @param context - Who calls.
   * @param chatId - A chat id that parsed.
   */
  mayReadChat(context: CapabilityHandlerContext, chatId: string): boolean;
  /**
   * Save the click as one wake of the chat, or say why not.
   *
   * @param chatId - A chat id that parsed.
   * @param action - The click, already read through its schema.
   * @param turnLaunch - Who clicked, and what holds their turn.
   */
  send(
    chatId: string,
    action: UiActionRequest,
    turnLaunch: NonNullable<HttpCallerFacts['turnLaunch']>
  ): Promise<SessionTriggerResponse | { readonly refused: Problem }>;
}

/** Set by the session routes; absent, every call says chats are not ready yet. */
let control: WidgetActionControl | undefined;

/**
 * Teach the click where to go.
 *
 * @param next - The click's work; `undefined` leaves the call answering that chats are not ready.
 */
export function setWidgetActionControl(next: WidgetActionControl | undefined): void {
  control = next;
}

/** `sessions.send_widget_action`: a click on an agent's widget, as the chat's next turn. */
export const sendWidgetActionCapability = defineCapability({
  id: 'sessions.send_widget_action',
  title: 'Send a click on an agent’s widget',
  description:
    'A click on an `agent`-kind widget action. Injects a structured `<ui_action>` block as the ' +
    'next user turn (trigger-only, 202; the turn streams over /events). The click is saved once ' +
    'per `eventId` (minted by the app per click, else by the server per request), so a retried ' +
    'request starts one turn. While the agent is still working, the click waits for its turn to ' +
    'end, for a few minutes at most; past that it is dropped rather than run against a later ' +
    'turn. It never waits in the composer as a queued message.',
  tier: 'act',
  area: null,
  areaNote: 'the turn it starts is held to what its caller carries',
  network: 'handler-rules',
  input: z.object({
    id: z.string().describe('The chat, by its session id.'),
    // As sent: read through `UiActionRequestSchema` after the caller and the id.
    click: z.unknown().optional(),
  }),
  httpBody: UiActionRequestSchema,
  output: SessionTriggerResponseSchema,
  surfaces: {
    http: {
      method: 'post',
      path: '/api/sessions/{sessionId}/ui-action',
      params: { sessionId: 'id' },
      bodyField: 'click',
      success: 202,
      callerFacts: ['turnLaunch', 'personSession'],
    },
  },
  httpErrors: {
    400: { description: '`invalid_request`: the chat id or the click is not valid.' },
    403: {
      description:
        '`desk_not_own`: not a chat or folder this caller may work in; `protected_folder`: a ' +
        'folder no agent may start in.',
      rebuilds: CHAT_PROBLEM_REBUILDS,
    },
    404: {
      description: '`session_not_found`: no such chat, or an agent caller may not read it.',
    },
    409: { description: '`conflict`: the chat id matches more than one chat.' },
    500: { description: '`internal_error`: something failed. The server log says why.' },
    503: {
      description:
        '`runtime_not_available`: the chat’s program isn’t running here; ' +
        '`temporarily_unavailable`: chats can’t be read right now.',
    },
  },
  invoke: async (_deps, input, context) => {
    if (!control) {
      throw new CapabilityToolError({ code: 'TURNS_UNAVAILABLE', error: SAYS.turnsNotReady });
    }
    const facts = context.request?.callerFacts;
    // Never a call over HTTP: one that cannot say what its turn carries starts nothing.
    if (!facts?.turnLaunch || !facts.personSession) {
      throw new Error('A widget click was sent with no caller.');
    }
    const chatId = readableChatId(input.id, context, control);
    if (facts.personSession.missing('window')) {
      throw new CapabilityToolError({
        code: 'SESSION_REQUIRED',
        error: 'Enter your password to confirm it’s you, then try again.',
      });
    }
    const click = UiActionRequestSchema.parse(input.click ?? {});
    const answer = await control.send(chatId, click, facts.turnLaunch);
    if ('refused' in answer) throw chatProblemError(answer.refused);
    return answer;
  },
});
