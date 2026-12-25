/**
 * Reading a tool server's app for a chat, as a capability the mount serves on
 * the path the app always used (DOR-4978): `sessions.read_app_resource`,
 * `POST /api/sessions/{sessionId}/mcp-app/resource`.
 *
 * ## Who may call it: exactly the hand route's callers
 *
 * The hand route asked nothing of the caller beyond the session read guard
 * (`routes/session-read-guard.ts`), which never runs in front of a path the
 * mount serves, so the call folds it in, as the other chat doors do: a chat id
 * that does not parse is refused first, then a chat the caller may not read
 * answers as one that does not exist, and only then is the body read. It acts
 * (the server opens a short-lived client to the tool server), and the hand route
 * answered a sign-in on your network, so it does too (`handler-rules`). No MCP
 * surface.
 *
 * The work runs on the computer side and is wired in by the session routes
 * ({@link setAppResourceControl}), so this front-door module imports no runtime
 * or session code.
 *
 * @module services/core/runtime-doors/chat-doors/chat-app-resource-capability
 */
import { z } from 'zod';
import {
  McpAppResourceRequestSchema,
  McpAppResourceResponseSchema,
  type McpAppResourceRequest,
  type McpAppResourceResponse,
} from '@dorkos/shared/schemas';

import {
  CapabilityToolError,
  defineCapability,
  ownRefusals,
  type CapabilityDefinition,
} from '../../capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../../capabilities/index.js';
import {
  chatDetailRefusalError,
  readableChatId,
  type ChatDetailRefusal,
} from '../chat-detail-capabilities.js';
import { RUNTIME_READ_SENTENCES as SAYS } from '../runtime-read-refusals.js';
import { orUnexpectedFault, UNEXPECTED_FAULT_ERRORS } from './unexpected-chat-fault.js';

/** The hand route's own refusals, word for word. */
const REFUSALS = {
  APP_SCHEME_REQUIRED: {
    status: 400,
    code: 'invalid_request',
    detail: 'Resource URI must use the ui:// scheme',
    when: 'the address is not a `ui://` one',
  },
  APP_ADDRESS_INVALID: {
    status: 400,
    code: 'invalid_request',
    detail: 'That isn’t an app resource address.',
    when: 'the address can’t be read',
  },
  // The hand route sent the title alone; the mount repeats it as the sentence.
  APP_CHAT_NOT_FOUND: {
    status: 404,
    code: 'session_not_found',
    detail: 'That chat wasn’t found.',
    when: 'the chat is not running here, does not exist, or is not the caller’s to read',
  },
  APP_NO_SERVERS_YET: {
    status: 404,
    code: 'not_found',
    detail: 'This chat has no MCP servers yet.',
    when: 'the chat has run no reply yet',
  },
  APP_SERVER_NOT_FOUND: {
    status: 404,
    code: 'not_found',
    detail: 'MCP server "{serverName}" not found for this chat',
    when: 'the chat has no server by that name',
  },
  APP_SERVER_NO_SETTINGS: {
    status: 404,
    code: 'not_found',
    detail: 'No settings for the "{serverName}" tool server.',
    when: 'the server’s settings are not known here',
  },
  APP_NOT_FOUND: {
    status: 404,
    code: 'not_found',
    detail: 'That tool server has no such app.',
    when: 'the server has no such resource',
  },
  APP_NOT_SHOWABLE: {
    status: 415,
    code: 'unsupported_media_type',
    detail: 'That tool server sent an app DorkOS can’t show.',
    when: 'the resource is not renderable HTML',
  },
  APP_READ_FAILED: {
    status: 502,
    code: 'upstream_unavailable',
    detail: 'The tool server didn’t send its app. Try again.',
    when: 'the server did not send the resource',
  },
} as const;

/** Why an app resource was not read: one of the door's own refusals. */
export type AppResourceRefusal = keyof typeof REFUSALS;

const refusals = ownRefusals(REFUSALS);

/** What the door asks this computer: the hand route's body. */
export interface AppResourceControl {
  /**
   * Whether this caller may read the chat: the session read guard's rule.
   *
   * @param context - Who calls.
   * @param chatId - A chat id that parsed.
   */
  mayReadChat(context: CapabilityHandlerContext, chatId: string): boolean;
  /**
   * Read the resource through the chat's own tool server.
   *
   * @param chatId - A chat id that parsed.
   * @param request - Which server, and which resource.
   */
  read(
    chatId: string,
    request: McpAppResourceRequest
  ): Promise<McpAppResourceResponse | { readonly refused: AppResourceRefusal } | ChatDetailRefusal>;
}

/** Set by the session routes; absent, every call says chats are not ready yet. */
let control: AppResourceControl | undefined;

/**
 * Teach the door where to act.
 *
 * @param next - The door's work; `undefined` leaves calls answering that chats are not ready.
 */
export function setAppResourceControl(next: AppResourceControl | undefined): void {
  control = next;
}

/** Whether a refusal is one of the door's own. */
function isOwn(refused: string): refused is AppResourceRefusal {
  return Object.hasOwn(REFUSALS, refused);
}

/** The app resource door on the capability mount, joined to the window doors' domain. */
export const chatAppResourceCapabilities: readonly CapabilityDefinition[] = [
  defineCapability({
    id: 'sessions.read_app_resource',
    title: 'Read a tool server’s app',
    description:
      'Reads a `ui://` MCP App resource (SEP-1865) for the app to show. The server opens its own ' +
      'short-lived MCP client with settings it keeps, which never travel to the ' +
      'caller. The address must use the `ui://` scheme, the resource must be `text/html`, and ' +
      'the server must be one of the chat’s MCP servers. An agent reads only for a chat it may read.',
    tier: 'act',
    area: null,
    areaNote: 'showing an app one of the chat’s own tool servers already offered',
    // The body as it arrives: read through `McpAppResourceRequestSchema` after the chat checks.
    input: z
      .object({
        id: z.string().describe('The chat, by its session id.'),
        serverName: z
          .unknown()
          .optional()
          .describe('The MCP server that owns the resource, a string. Required.'),
        uri: z.unknown().optional().describe('The `ui://` address to read, a string. Required.'),
      })
      .catchall(z.unknown()),
    output: McpAppResourceResponseSchema,
    surfaces: {
      http: {
        method: 'post',
        path: '/api/sessions/{sessionId}/mcp-app/resource',
        params: { sessionId: 'id' },
      },
    },
    network: 'handler-rules',
    httpErrors: {
      ...refusals.httpErrors,
      409: { description: '`conflict`: the chat id matches more than one chat.' },
      503: {
        description:
          '`runtime_not_available`: the chat’s program is not running here, or ' +
          '`temporarily_unavailable`: chats can’t be read right now.',
      },
      ...UNEXPECTED_FAULT_ERRORS,
    },
    invoke: async (_deps, input, context) => {
      const work = control;
      if (!work) {
        throw new CapabilityToolError({ code: 'TURNS_UNAVAILABLE', error: SAYS.turnsNotReady });
      }
      const chatId = readableChatId(input.id, context, work);
      const { id: _chat, ...body } = input;
      const request = McpAppResourceRequestSchema.parse(body);
      const answer = await orUnexpectedFault('sessions.read_app_resource', () =>
        work.read(chatId, request)
      );
      if (!('refused' in answer)) return answer;
      if (isOwn(answer.refused)) throw refusals.refuse(answer.refused);
      throw chatDetailRefusalError(answer as ChatDetailRefusal);
    },
  }),
];
