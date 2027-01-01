/**
 * Changing one chat's settings or title, as the capability the mount serves on
 * `PATCH /api/sessions/{sessionId}` (`sessions.update`, DOR-4978).
 *
 * ## Who may call it: exactly the hand route's callers
 *
 * The app, a person's own key and an agent that may read the chat all reach it. Four things
 * decide, in the hand route's order:
 *
 * 1. The session read guard (`routes/session-read-guard.ts`), which runs in front of every hand
 *    route under `/api/sessions/:id` and never in front of a path the mount serves: an agent gets
 *    `session_not_found` for a chat it may not read.
 * 2. **Only the person changes how much a chat may do** (DOR-3330): a change that names a
 *    permission mode needs a caller past the agent bar. A person missing only their session,
 *    asking from the app, is asked for it (`401 person_session_required`, written by
 *    `http/person-session-refusal.ts` once the missing session is noted).
 * 3. The chat id, then the body. An id that does not parse skips the first check, as on the
 *    hand route, so the mode rule answers ahead of it. A key held to its own chats is the
 *    exception: any id it isn't in, malformed or not, is `session_not_found` first.
 * 4. The write's own checks (`routes/session-settings-patch.ts`): whose saved chat it is, the
 *    mode and the model the chat's runtime can run, and from your network never a higher mode
 *    (DOR-3037), which is why it declares `handler-rules`.
 *
 * For a key whose level asks a person first, the first two also run before anyone is asked
 * (`preflight`): no yes could let a key change the mode.
 *
 * The body arrives whole (`http.bodyField`) and unchecked, so the checks before it answer first
 * and a body that is missing or is not an object is refused by the settings schema.
 *
 * The write runs on the computer side and is wired in by the session routes
 * ({@link setChatSettingsControl}). It answers a refusal as the problem the hand route sent, and
 * the mount sends that through its own schema (`chat-problem-refusal.ts`).
 *
 * @module services/core/runtime-doors/chat-writes/chat-settings-capability
 */
import { z } from 'zod';
import type { Problem } from '@dorkos/shared/problem';
import {
  SessionUpdateResponseSchema,
  UpdateSessionRequestSchema,
  type UpdateSessionRequest,
} from '@dorkos/shared/schemas';

import {
  CapabilityToolError,
  defineCapability,
  type CapabilityDefinition,
} from '../../capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../../capabilities/index.js';
import type { HttpCallerFacts } from '../../capabilities/context/caller-facts.js';
import { readableChatId } from '../chat-detail-capabilities.js';
import { CHAT_PROBLEM_REBUILDS, chatProblemError } from './chat-problem-refusal.js';
import { RUNTIME_READ_SENTENCES as SAYS } from '../runtime-read-refusals.js';

/** What the write asks about its caller, each answer worked out when it is read. */
export interface ChatSettingsCaller extends NonNullable<HttpCallerFacts['personChat']> {
  /** Whether the caller clears the bar an agent never clears. */
  readonly clearsAgentBar: boolean;
  /** Whether the request came from your network. */
  readonly fromNetwork: boolean;
}

/** The changed chat, or the problem the write refused with. */
export type ChatSettingsAnswer =
  | {
      /** The chat as it is now. */
      readonly body: object;
      /** A stricter mode was saved that the reply already running never heard about. */
      readonly pending: boolean;
    }
  | { readonly refused: Problem };

/** What the settings door asks this computer: the hand route's body. */
export interface ChatSettingsControl {
  /**
   * Whether this caller may read the chat: the session read guard's rule.
   *
   * @param context - Who calls.
   * @param chatId - A chat id that parsed.
   */
  mayReadChat(context: CapabilityHandlerContext, chatId: string): boolean;
  /**
   * Save the settings and the title, and answer with the chat. Never throws: a failure is
   * logged there and answered as a refusal.
   *
   * @param chatId - A chat id that parsed.
   * @param cwd - The folder the caller named, if any.
   * @param settings - The change, already read through its schema.
   * @param caller - Who asks.
   */
  update(
    chatId: string,
    cwd: string | undefined,
    settings: UpdateSessionRequest,
    caller: ChatSettingsCaller
  ): Promise<ChatSettingsAnswer>;
}

/** Set by the session routes; absent, every call says chats are not ready yet. */
let control: ChatSettingsControl | undefined;

/**
 * Teach the settings door where to act.
 *
 * @param next - The door's work; `undefined` leaves the calls answering that chats are not ready.
 */
export function setChatSettingsControl(next: ChatSettingsControl | undefined): void {
  control = next;
}

/** Whether a change names a permission mode, whatever the mode is. */
function namesMode(settings: unknown): boolean {
  return ((settings ?? {}) as { permissionMode?: unknown }).permissionMode !== undefined;
}

/**
 * Only the person changes how much a chat may do. Asked of the body as sent, before it is
 * checked, so a caller that may not is told so whatever else the body holds.
 *
 * @throws `PERSON_ONLY`, which the `/api` chain turns into the ask for the person's session when
 *   that is all they are missing.
 */
function refuseModeChange(settings: unknown, context: CapabilityHandlerContext): void {
  if (!namesMode(settings) || context.request?.clearsAgentBar) return;
  context.request?.callerFacts?.personSession?.missing('app');
  throw new CapabilityToolError({
    code: 'CHAT_MODE_PERSON_ONLY',
    error: 'Only you can change what this chat may do.',
  });
}

/**
 * The checks ahead of the body's own, in order: chats are ready, the caller may read this chat,
 * and only the person changes its permission mode.
 *
 * @param input - The chat id and the settings, as sent.
 * @param context - Who calls.
 * @returns The chat id, parsed, and where to save.
 */
function openChat(
  input: { readonly id: string; readonly settings?: unknown },
  context: CapabilityHandlerContext
): { readonly chatId: string; readonly work: ChatSettingsControl } {
  if (!control) {
    throw new CapabilityToolError({ code: 'TURNS_UNAVAILABLE', error: SAYS.turnsNotReady });
  }
  // The read guard passes an id that does not parse, which was refused after the mode bar.
  const parses = z.string().uuid().safeParse(input.id).success;
  if (!parses) refuseModeChange(input.settings, context);
  const chatId = readableChatId(input.id, context, control);
  refuseModeChange(input.settings, context);
  return { chatId, work: control };
}

/** Who asks, from the request's facts; a call with none (never one over HTTP) is refused. */
function callerOf(context: CapabilityHandlerContext): ChatSettingsCaller {
  const { request } = context;
  const chat = request?.callerFacts?.personChat;
  if (!request || !chat) {
    throw new CapabilityToolError({ code: 'PERSON_ONLY', error: 'Only a person can do that.' });
  }
  return {
    refusal: chat.refusal,
    ownerKey: chat.ownerKey,
    get clearsAgentBar() {
      return request.clearsAgentBar;
    },
    get fromNetwork() {
      return request.fromNetwork;
    },
  };
}

/** `sessions.update`: change a chat's settings or title. */
export const updateChatCapability: CapabilityDefinition = defineCapability({
  id: 'sessions.update',
  title: 'Update chat settings',
  description:
    'Changes a chat’s permission mode, model, effort, fast mode or title, and answers with the ' +
    'chat. Only the person changes its permission mode, and from your network it only goes ' +
    'down. An agent changes only a chat it may read.\n\n' +
    'The chosen mode is always saved. When it could not also be delivered to a reply already in ' +
    'flight AND it was a tightening (the agent must now ask more, or may reach less far), the ' +
    'answer is `202` with `permissionModePendingUntilNextTurn: true` — saved, in force from the ' +
    'next reply, and NOT governing the reply already running. A loosening in the same position ' +
    'stays a plain `200`: it costs a few extra approval prompts for the rest of one turn and ' +
    'corrects itself. By id the status is always `200`, and the same field says it.\n\n' +
    'A chat with no recorded runtime is answered with the inference reads fall back to, ' +
    'which can differ from the `runtime` hint you sent — so that answer carries ' +
    '`runtimeUnbound: true` and you can tell a guess from a binding. This is not only a ' +
    'brand-new chat: the binding is written by an interactive chat’s first turn and by ' +
    'nothing else, so a scheduled or room-driven chat can have run many turns and still have ' +
    'no owner. The field is absent once one is recorded, and it never appears as `false`.',
  tier: 'act',
  area: null,
  areaNote: 'the chat’s own bars decide; only a person changes what it may do',
  network: 'handler-rules',
  input: z.object({
    id: z.string().describe('The chat, by its session id.'),
    // Read as the hand route read its query: one that is not a single string is ignored.
    cwd: z
      .unknown()
      .optional()
      .openapi({ type: 'string', description: 'Project directory (boundary-checked).' }),
    // As sent: read through `UpdateSessionRequestSchema` after the chat checks.
    settings: UpdateSessionRequestSchema.catch((sent) => sent?.input as UpdateSessionRequest),
  }),
  httpBody: UpdateSessionRequestSchema,
  output: SessionUpdateResponseSchema,
  surfaces: {
    http: {
      method: 'patch',
      path: '/api/sessions/{sessionId}',
      params: { sessionId: 'id' },
      query: ['cwd'],
      bodyField: 'settings',
      successes: [202],
      callerFacts: ['personSession', 'personChat'],
      stability: 'stable',
    },
  },
  httpErrors: {
    400: {
      description:
        '`invalid_request`: the chat id or the body is not valid, or the chat’s runtime does ' +
        'not have that permission mode or model.',
    },
    403: {
      description:
        '`person_only`: only the person changes a chat’s permission mode; ' +
        '`not_from_network`: a higher mode, asked for from your network; ' +
        '`outside_boundary` or `forbidden`: the chat’s folder is one DorkOS may not use.',
      says: {
        CHAT_MODE_PERSON_ONLY: {
          code: 'person_only',
          detail: 'Only you can change what this chat may do.',
        },
      },
      rebuilds: CHAT_PROBLEM_REBUILDS,
    },
    404: {
      description: '`session_not_found`: no such chat, or an agent caller may not read it.',
    },
    409: { description: '`conflict`: the chat id matches more than one chat.' },
    500: { description: '`internal_error`: the change failed. The server log says why.' },
    501: {
      description:
        '`not_supported`: settings for a chat running on another computer can’t be changed here.',
    },
    503: {
      description:
        '`runtime_not_available`: the chat’s program isn’t running here; ' +
        '`temporarily_unavailable`: chats can’t be read right now.',
    },
  },
  // Runs before the permission gate, and only refuses. It covers just the call a key's level would
  // ask a person about; every other caller hears the same checks from the handler below.
  preflight: async (_deps, input, context) => {
    const call = { id: 'sessions.update', tier: 'act', input } as const;
    if (namesMode(input.settings) && context.keyWrites?.asks(call)) openChat(input, context);
    // It has no connected-app authority to bind, so the gate decides as it would without it.
    return undefined as never;
  },
  invoke: async (_deps, input, context) => {
    const { chatId, work } = openChat(input, context);
    const answer = await work.update(
      chatId,
      typeof input.cwd === 'string' ? input.cwd : undefined,
      UpdateSessionRequestSchema.parse(input.settings),
      callerOf(context)
    );
    if ('refused' in answer) throw chatProblemError(answer.refused);
    if (!answer.pending) return answer.body as never;
    context.httpAnswer?.status(202);
    return { ...answer.body, permissionModePendingUntilNextTurn: true } as never;
  },
});
