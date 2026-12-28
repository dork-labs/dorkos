/**
 * What an app window hands in about a chat's preview page, as capabilities the
 * mount serves on the paths the app always used (DOR-4978):
 *
 * | Capability                        | Path                                             |
 * | --------------------------------- | ------------------------------------------------ |
 * | `sessions.hand_in_page_captures`  | `POST /api/sessions/{sessionId}/devtools/ingest` |
 * | `sessions.hand_in_browser_result` | `POST /api/sessions/{sessionId}/devtools/action` |
 *
 * The shim in the page reports to the app, which forwards bounded reports here
 * (DOR-213). Agents' browser tools read them as unverified page evidence. They are
 * two doors because a result is awaited by a tool call and is posted the moment it
 * exists, while captures are batched. Both answer an empty `204`.
 *
 * ## Who may call them: the app's window
 *
 * Page hand-ins come from the app's window, so no program's key may call them
 * (`KEY_WRITES`). Beyond that each asks what the hand route asked, the session read
 * guard, as the other chat doors do. A sign-in on your network handed them in, so
 * it does too (`handler-rules`). No MCP surface.
 *
 * **Any well-formed chat id is taken, known or not.** A runtime only knows the
 * chats it has run since the server started, and a reopened chat's page reports
 * its load errors before the first turn. Checking would drop exactly those. The
 * store holds them in memory only, within a budget per chat and a cap on chats.
 *
 * **The window's id is passed on as it was sent, and none is made up.** The window
 * that last claimed a page is the one agents drive, so an invented id would take
 * the page from the window really showing it. A caller with no id still hands in
 * its captures; it cannot claim.
 *
 * **Audit:** a person's own call that landed leaves no row, as the hand routes left
 * none of their own (`personCallsUnrecorded`): a window sends these by itself, many
 * times a minute. A row that is written never holds what the page said.
 *
 * @module services/core/runtime-doors/chat-doors/chat-devtools-capabilities
 */
import { z } from 'zod';
import {
  DevtoolsActionResultSchema,
  DevtoolsIngestSchema,
  type DevtoolsActionResult,
  type DevtoolsIngest,
} from '@dorkos/shared/schemas';

import {
  CapabilityToolError,
  defineCapability,
  ownRefusals,
  type CapabilityDefinition,
} from '../../capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../../capabilities/index.js';
import { readableChatId } from '../chat-detail-capabilities.js';
import { RUNTIME_READ_SENTENCES as SAYS } from '../runtime-read-refusals.js';

const refusals = ownRefusals({
  PAGE_CAPTURES_TOO_LARGE: {
    status: 413,
    code: 'request_too_large',
    detail: 'That DevTools batch is over the size limit.',
    when: 'a list, a console entry or the screenshot is over its size limit',
  },
});

/** What the DevTools doors ask this computer: the hand routes' bodies. */
export interface ChatDevtoolsControl {
  /**
   * Whether this caller may read the chat: the session read guard's rule.
   *
   * @param context - Who calls.
   * @param chatId - A chat id that parsed.
   */
  mayReadChat(context: CapabilityHandlerContext, chatId: string): boolean;
  /**
   * Keep what the page reported, and the window's claim on it.
   *
   * @param chatId - A chat id that parsed, known or not.
   * @param captures - The batch.
   * @param clientId - The window, exactly as it named itself; `undefined` claims nothing.
   */
  ingest(chatId: string, captures: DevtoolsIngest, clientId: string | undefined): void;
  /**
   * Hand one result to the tool call waiting for it. It is found by its own request id,
   * never by the chat, whose id may change between the two.
   *
   * @param result - What the page did.
   * @param clientId - The window, exactly as it named itself.
   */
  resolveAction(result: DevtoolsActionResult, clientId: string | undefined): void;
}

/** Set by the session routes; absent, every call says chats are not ready yet. */
let control: ChatDevtoolsControl | undefined;

/**
 * Teach the DevTools doors where to act.
 *
 * @param next - The doors' work; `undefined` leaves calls answering that chats are not ready.
 */
export function setChatDevtoolsControl(next: ChatDevtoolsControl | undefined): void {
  control = next;
}

/** The work, or the refusal for a server that has not wired it. */
function controlOf(): ChatDevtoolsControl {
  if (!control) {
    throw new CapabilityToolError({ code: 'TURNS_UNAVAILABLE', error: SAYS.turnsNotReady });
  }
  return control;
}

/**
 * Whether a refused batch is only too big, which is told apart from one that is
 * malformed: a list or the screenshot over its cap, or a console entry whose
 * arguments are (a `custom` issue at the entry's `args`, matched by its place and
 * never by its words).
 *
 * @param error - Why the batch did not parse.
 */
function isOverCap(error: z.ZodError): boolean {
  return error.issues.some(
    (issue) =>
      (issue.code === 'too_big' &&
        (issue.path[0] === 'console' ||
          issue.path[0] === 'network' ||
          issue.path[0] === 'screenshot')) ||
      (issue.code === 'custom' && issue.path.at(-1) === 'args')
  );
}

/** What both doors share. */
const HAND_IN = {
  tier: 'act',
  area: null,
  areaNote: 'what the app’s own window reports about a page it shows',
  output: z.null(),
  network: 'handler-rules',
  personCallsUnrecorded: true,
} as const;

const ChatIdField = z.string().describe('The chat, by its session id, known here or not.');

const CHAT_ERRORS = {
  400: {
    description: '`invalid_request`: the chat id is not valid, or the body failed its checks.',
  },
  404: { description: '`session_not_found`: an agent caller may not read this chat.' },
} as const;

const CLIENT_ID_NOTE =
  'Send the window’s own id as `X-Client-Id`; without it, nothing is claimed for a window.';

/** The DevTools doors on the capability mount, joined to the window doors' domain. */
export const chatDevtoolsCapabilities: readonly CapabilityDefinition[] = [
  defineCapability({
    ...HAND_IN,
    id: 'sessions.hand_in_page_captures',
    title: 'Hand in a page’s console, network and screenshot captures',
    description:
      'The app forwards what a chat’s preview page reported, for the agent’s browser tools to ' +
      'read as unverified page evidence. Any well-formed chat id is taken, known or not. ' +
      `Captures are held in memory only, within a per-chat budget. ${CLIENT_ID_NOTE}`,
    // The body as it arrives: read through `DevtoolsIngestSchema` after the chat checks.
    input: z.object({
      id: ChatIdField,
      captures: z.unknown().optional().describe('The batch of captures. Required.'),
    }),
    httpBody: DevtoolsIngestSchema,
    surfaces: {
      http: {
        method: 'post',
        path: '/api/sessions/{sessionId}/devtools/ingest',
        params: { sessionId: 'id' },
        bodyField: 'captures',
        success: 204,
        callerFacts: ['clientIdAsSent'],
        stability: 'internal',
      },
    },
    httpErrors: { ...CHAT_ERRORS, ...refusals.httpErrors },
    invoke: async (_deps, input, context) => {
      const work = controlOf();
      const chatId = readableChatId(input.id, context, work);
      const batch = DevtoolsIngestSchema.safeParse(input.captures);
      if (!batch.success) {
        if (isOverCap(batch.error)) throw refusals.refuse('PAGE_CAPTURES_TOO_LARGE');
        throw batch.error;
      }
      // An empty id is no id, so it claims nothing either.
      work.ingest(chatId, batch.data, context.request?.callerFacts?.clientIdAsSent || undefined);
      return null;
    },
  }),
  defineCapability({
    ...HAND_IN,
    id: 'sessions.hand_in_browser_result',
    title: 'Hand in the result of one browser action',
    description:
      'What one click, typing or other action the agent asked for did on the page, keyed by ' +
      'its `requestId`. A result nothing is waiting for any more is taken and dropped. ' +
      CLIENT_ID_NOTE,
    // The body as it arrives: read through `DevtoolsActionResultSchema` after the chat checks.
    input: z.object({
      id: ChatIdField,
      result: z.unknown().optional().describe('What the action did. Required.'),
    }),
    httpBody: DevtoolsActionResultSchema,
    surfaces: {
      http: {
        method: 'post',
        path: '/api/sessions/{sessionId}/devtools/action',
        params: { sessionId: 'id' },
        bodyField: 'result',
        success: 204,
        callerFacts: ['clientIdAsSent'],
        stability: 'internal',
      },
    },
    httpErrors: CHAT_ERRORS,
    invoke: async (_deps, input, context) => {
      const work = controlOf();
      readableChatId(input.id, context, work);
      const result = DevtoolsActionResultSchema.parse(input.result);
      work.resolveAction(result, context.request?.callerFacts?.clientIdAsSent);
      return null;
    },
  }),
];
