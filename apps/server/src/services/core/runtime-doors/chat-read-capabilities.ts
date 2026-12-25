/**
 * The chat reads the app makes on every window, as capabilities the mount
 * serves on the paths the app always used (DOR-4978):
 *
 * | Capability            | Path                                  |
 * | --------------------- | ------------------------------------- |
 * | `sessions.list`       | `GET /api/sessions`                   |
 * | `sessions.get`        | `GET /api/sessions/{sessionId}`       |
 * | `sessions.list_recent`| `GET /api/sessions/recent`            |
 *
 * The last two move together: on the mount, `GET /api/sessions/{sessionId}` would
 * answer `recent` too if the hand route stayed behind it, and the mount orders
 * its own routes static first.
 *
 * ## Who may call them: exactly the hand routes' callers
 *
 * The hand routes asked nothing of the caller beyond the session gate. The
 * one-chat read sat behind the session read guard (`routes/session-read-guard.ts`),
 * which runs in front of every hand route under `/api/sessions/:id` and never in
 * front of a path the mount serves, so `sessions.get` folds it in, as
 * `sessions.get_chat_activity` does: a chat id that does not parse is refused
 * first, then an agent gets `session_not_found` for a chat it may not read. The
 * two lists filter per reader before the page is cut and seal their cursors to
 * the reader, as the hand routes did. All observe, so a sign-in on your network
 * reads them as before. No MCP surface: an agent reads chats through its own tools.
 *
 * The work runs on the computer side and is wired in by the session routes
 * ({@link setChatReadControl}), so this front-door module imports no runtime or
 * session code. Refusals keep the hand routes' codes and sentences
 * (`runtime-read-refusals.ts`).
 *
 * @module services/core/runtime-doors/chat-read-capabilities
 */
import { z } from 'zod';
import {
  ListSessionsQuerySchema,
  RecentSessionsQuerySchema,
  RecentSessionsResponseSchema,
  SessionListResponseSchema,
  SessionSchema,
  type ListSessionsQuery,
  type RecentSessionsQuery,
  type RecentSessionsResponse,
  type Session,
  type SessionListResponse,
} from '@dorkos/shared/schemas';
import { ProblemSchema } from '@dorkos/shared/problem';

import {
  CapabilityToolError,
  defineCapability,
  ownRefusals,
  type CapabilityDefinition,
} from '../capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../capabilities/index.js';
import type { CallerPrincipal } from '../../../lib/caller-principal.js';
import { RUNTIME_READ_SENTENCES as SAYS } from './runtime-read-refusals.js';
import {
  chatDetailRefusalError,
  readableChatId,
  type ChatDetailRefusal,
} from './chat-detail-capabilities.js';
import { orUnexpectedFault, UNEXPECTED_FAULT_ERRORS } from './chat-doors/unexpected-chat-fault.js';

/**
 * Why the one-chat read did not answer with a chat: a chat detail refusal, or
 * a chat whose original mini-app start is still opening (`409
 * session_start_pending`, with the start's `runId`, `startState` and, when it
 * has one, `startTitle`).
 */
export type ChatReadRefusal =
  | ChatDetailRefusal
  | {
      readonly refused: 'start-pending';
      readonly start: {
        readonly runId: string;
        readonly startState: string;
        readonly startTitle?: string;
      };
    };

/** What the chat read doors ask this computer: the hand routes' bodies. */
export interface ChatReadControl {
  /**
   * Whether this caller may read the chat: the session read guard's rule.
   *
   * @param context - Who calls.
   * @param chatId - A chat id that parsed.
   */
  mayReadChat(context: CapabilityHandlerContext, chatId: string): boolean;
  /**
   * One chat, with its stored settings, origin and fleet overlays.
   *
   * @param chatId - A chat id that parsed.
   * @param cwd - The folder the caller named, if any.
   * @param principal - Who asks, as `readCallerPrincipal` reads a request.
   */
  chat(
    chatId: string,
    cwd: string | undefined,
    principal: CallerPrincipal
  ): Promise<Session | ChatReadRefusal>;
  /**
   * One page of the latest chats across every agent, filtered for this caller.
   *
   * @param query - The parsed page query.
   * @param context - Who calls, for the reader the page is filtered and sealed for.
   * @throws The mount's `INVALID_CURSOR` refusal for a cursor this list did not give.
   */
  recent(
    query: RecentSessionsQuery,
    context: CapabilityHandlerContext
  ): Promise<RecentSessionsResponse>;
  /**
   * One page of a folder's chats, filtered for this caller; or why not.
   *
   * @param query - The parsed query.
   * @param context - Who calls, for the reader the page is filtered and sealed for.
   * @throws The mount's `INVALID_CURSOR` refusal for a cursor this list did not give.
   */
  list(
    query: ListSessionsQuery,
    context: CapabilityHandlerContext
  ): Promise<SessionListResponse | ChatDetailRefusal | { readonly refused: 'unknown-runtime' }>;
}

/** Set by the session routes; absent, every call says chats are not ready yet. */
let control: ChatReadControl | undefined;

/**
 * Teach the chat read doors where to act.
 *
 * @param next - The doors' work; `undefined` leaves the calls answering that chats are not ready.
 */
export function setChatReadControl(next: ChatReadControl | undefined): void {
  control = next;
}

/** The work, or the refusal for a server that has not wired it. */
function controlOf(): ChatReadControl {
  if (!control) {
    throw new CapabilityToolError({ code: 'TURNS_UNAVAILABLE', error: SAYS.turnsNotReady });
  }
  return control;
}

/**
 * Who asks, as `readCallerPrincipal` reads an HTTP request: anything that
 * presented an agent identity, resolved or not, is an agent; a per-user key a
 * program; anyone else the person. The window doors read the caller the same way.
 *
 * @param context - Who calls.
 */
export function principalOf(context: CapabilityHandlerContext): CallerPrincipal {
  if (context.identity !== undefined || context.agentIdentityPresented === true) {
    return { kind: 'agent' };
  }
  const caller = context.caller;
  if (caller?.kind === 'program') {
    return { kind: 'program', userId: caller.accountId, keyId: caller.keyId };
  }
  return { kind: 'operator' };
}

/** The 409 a chat still opening answers: the problem document, with its start. */
const START_PENDING = ProblemSchema.extend({
  runId: z.string().optional(),
  startState: z.string().optional(),
  startTitle: z.string().optional(),
});

/** The folder list's own refusal, as the hand route said it. */
const listRefusals = ownRefusals({
  LIST_UNKNOWN_RUNTIME: {
    status: 400,
    code: 'invalid_request',
    detail: 'Unknown runtime: {runtime}',
    when: 'a query value is not valid, no such runtime runs here, or the cursor was not given by this list for this caller',
  },
  // A blank name fills no placeholder, so the hand route's words for one are written out.
  LIST_BLANK_RUNTIME: {
    status: 400,
    code: 'invalid_request',
    detail: 'Unknown runtime: ',
    when: 'the runtime is blank',
  },
});

/** The chat read doors, joined to the window doors' domain. */
export const chatReadCapabilities: readonly CapabilityDefinition[] = [
  defineCapability({
    id: 'sessions.list',
    title: 'List a folder’s chats',
    description:
      'One page of the chats in a folder, across every registered runtime, latest activity first ' +
      '(`updatedAt`, then id); pass `nextCursor` as `cursor` for the next page. A chat updated ' +
      'while paging can repeat or be missed. An agent lists agent work only, filtered before the ' +
      'page is cut, and its cursor works only for it; a cursor another caller got, or one from ' +
      'before a restart, is refused `400`. Runtimes that fail or time out become `warnings` ' +
      'entries with partial results. Each chat carries its `accountId`, its live `status` ' +
      '(lifecycle and any usage limit; absent when the chat is not live and has no stored limit, ' +
      'read as idle), and its flow `trackerItems` (every item it works on, newest first, ' +
      'including work it started in chats of their own); `accountUsage` covers the distinct ' +
      'accounts on the page, omitted when there are none.',
    tier: 'observe',
    area: null,
    areaNote: 'reading the chats an agent may read is the point',
    input: ListSessionsQuerySchema,
    output: SessionListResponseSchema,
    surfaces: { http: { method: 'get', path: '/api/sessions', stability: 'preview' } },
    httpErrors: {
      ...listRefusals.httpErrors,
      403: {
        description:
          '`outside_boundary`: the folder is outside the ones DorkOS may use, or `forbidden`: ' +
          'DorkOS may not read it.',
      },
      ...UNEXPECTED_FAULT_ERRORS,
    },
    invoke: async (_deps, input, context) => {
      const work = controlOf();
      const answer = await orUnexpectedFault('sessions.list', () => work.list(input, context));
      if (!('refused' in answer)) return answer;
      if (answer.refused === 'unknown-runtime') {
        throw listRefusals.refuse(input.runtime ? 'LIST_UNKNOWN_RUNTIME' : 'LIST_BLANK_RUNTIME');
      }
      throw chatDetailRefusalError(answer);
    },
  }),
  defineCapability({
    id: 'sessions.get',
    title: 'Read one chat',
    description:
      'One chat: its title, runtime, permission mode, model and settings as saved, where it ' +
      'came from (a room, a schedule), its account and live status with the account’s usage, ' +
      'and any tools it was opened without. `cwd` names the chat’s folder when the server ' +
      'cannot place it. A chat a mini app started that is still opening answers `409 ' +
      'session_start_pending` with its `runId`, `startState` and `startTitle`, to the person ' +
      'only. An agent reads only a chat it may read.',
    tier: 'observe',
    area: null,
    areaNote: 'reading a chat an agent may read is the point',
    input: z.object({
      id: z.string().describe('The chat, by its session id.'),
      cwd: z.string().optional().describe('The chat’s folder, when the server cannot place it.'),
    }),
    output: SessionSchema,
    surfaces: {
      http: {
        method: 'get',
        path: '/api/sessions/{sessionId}',
        params: { sessionId: 'id' },
        stability: 'stable',
      },
    },
    httpErrors: {
      400: { description: '`invalid_request`: the chat id is not valid.' },
      403: {
        description:
          '`outside_boundary`: the chat’s folder is outside the ones DorkOS may use, or ' +
          '`forbidden`: DorkOS may not read it.',
      },
      404: {
        description: '`session_not_found`: no such chat, or an agent caller may not read it.',
      },
      409: {
        description:
          '`session_start_pending`: this person’s original mini-app run has no readable chat ' +
          'yet. The response includes its runId, startState and optional startTitle. Or ' +
          '`conflict`: the chat id matches more than one chat.',
        schema: START_PENDING,
      },
    },
    invoke: async (_deps, input, context) => {
      const work = controlOf();
      const chatId = readableChatId(input.id, context, work);
      const answer = await work.chat(chatId, input.cwd || undefined, principalOf(context));
      if (!('refused' in answer)) return answer;
      if (answer.refused === 'start-pending') {
        throw new CapabilityToolError({
          code: 'SESSION_START_PENDING',
          error: 'This chat is still getting ready.',
          ...answer.start,
        });
      }
      throw chatDetailRefusalError(answer);
    },
  }),
  defineCapability({
    id: 'sessions.list_recent',
    title: 'List the latest chats across every agent',
    description:
      'One page of chats across every registered agent, latest activity first (`updatedAt`, ' +
      'then id), with each agent’s latest activity in `agentActivity` and each runtime that ' +
      'failed or timed out in `warnings`; pass `nextCursor` as `cursor` for the next page. ' +
      'With `touchedSince`, the first page also holds every chat you opened or wrote in at or ' +
      'after that time, beyond `limit`, and later pages leave them out; a later page asked ' +
      'with another `touchedSince`, or without it, is refused. An agent lists agent work ' +
      'only, and its cursor works only for it.',
    tier: 'observe',
    area: null,
    areaNote: 'reading the chats an agent may read is the point',
    input: RecentSessionsQuerySchema,
    output: RecentSessionsResponseSchema,
    surfaces: { http: { method: 'get', path: '/api/sessions/recent', stability: 'preview' } },
    httpErrors: {
      400: {
        description:
          '`invalid_request`: a query value is not valid, or the cursor was not given by this ' +
          'list for this caller and this `touchedSince`.',
      },
    },
    invoke: async (_deps, input, context) => controlOf().recent(input, context),
  }),
];
