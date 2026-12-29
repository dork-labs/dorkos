/**
 * What an app window does to a chat's own program, as capabilities the mount
 * serves on the paths the app always used (DOR-4978):
 *
 * | Capability                | Path                                            |
 * | ------------------------- | ----------------------------------------------- |
 * | `sessions.fork`           | `POST /api/sessions/{sessionId}/fork`           |
 * | `sessions.reload_plugins` | `POST /api/sessions/{sessionId}/reload-plugins` |
 * | `sessions.switch_now`     | `POST /api/sessions/{sessionId}/process/switch` |
 *
 * None of them starts a turn.
 *
 * ## Who may call them: exactly the hand routes' callers
 *
 * **Fork and reload** asked nothing of the caller beyond the session read guard
 * (`routes/session-read-guard.ts`), which never runs in front of a path the mount
 * serves, so each folds it in, as the other chat doors do: a chat id that does not
 * parse is refused first, then a chat the caller may not read answers as one that
 * does not exist, and only then is the body read. A fork also runs only where its
 * caller may start a chat, asked with the launcher the server read from the request
 * (`callerFacts: ['launcher', 'turnLaunch']`), never from the input.
 *
 * **Switch now** ends an agent's running work on a person's say-so, so it is the
 * owner's alone (`callerBar: 'account-owner'`), in the hand route's two sentences.
 * The bar runs before the chat is looked at.
 *
 * A sign-in on your network reached all three hand routes, so it reaches these
 * (`handler-rules`). No MCP surface.
 *
 * The work runs on the computer side and is wired in by the session routes
 * ({@link setChatProcessControl}), so this front-door module imports no runtime
 * or session code.
 *
 * @module services/core/runtime-doors/chat-doors/chat-process-capabilities
 */
import { z } from 'zod';
import type { Problem } from '@dorkos/shared/problem';
import {
  ForkSessionRequestSchema,
  ReloadPluginsResultSchema,
  SessionSchema,
  type ForkSessionRequest,
  type ReloadPluginsResult,
  type Session,
} from '@dorkos/shared/schemas';

import {
  CapabilityToolError,
  defineCapability,
  ownRefusals,
  type CapabilityDefinition,
} from '../../capabilities/capability-definition.js';
import type { HttpCallerFacts } from '../../capabilities/context/caller-facts.js';
import type { RebuiltRefusal } from '../../capabilities/declarations/refusal-sentences.js';
import type { CapabilityHandlerContext } from '../../capabilities/index.js';
import {
  chatDetailRefusalError,
  readableChatId,
  type ChatDetailRefusal,
} from '../chat-detail-capabilities.js';
import { RUNTIME_READ_SENTENCES as SAYS } from '../runtime-read-refusals.js';
import { orUnexpectedFault, UNEXPECTED_FAULT_ERRORS } from './unexpected-chat-fault.js';

/** Who is forking, as the launch place rule reads it. */
type ForkLauncher = NonNullable<HttpCallerFacts['launcher']>;

/** Why a caller may not name a folder, as the launch facts answer it. */
type ForkFolderRefusal = NonNullable<HttpCallerFacts['turnLaunch']>['folderRefusal'];

/** The hand routes' own refusals, word for word. */
const FORK_REFUSALS = {
  FORK_CHAT_NOT_FOUND: {
    status: 404,
    code: 'session_not_found',
    detail: 'Nothing was forked.',
    when: 'the chat does not exist, is not the caller’s to read, or had nothing to fork',
  },
  FORK_FAILED: {
    status: 500,
    code: 'internal_error',
    detail: 'The fork failed. Try again.',
    when: 'the chat’s program could not fork it',
  },
} as const;

const RELOAD_REFUSALS = {
  RELOAD_NEEDS_A_MESSAGE: {
    status: 409,
    code: 'conflict',
    detail: 'Send a message first, then reload plugins.',
    when: 'the chat has no running agent yet, or its id matches more than one chat',
  },
  RELOAD_FAILED: {
    status: 500,
    code: 'internal_error',
    detail: 'Plugin reload failed.',
    when: 'the reload failed',
  },
  RELOAD_NOT_SUPPORTED: {
    status: 501,
    code: 'not_supported',
    detail: 'This chat’s program can’t reload plugins.',
    when: 'the chat’s program has no plugins to reload',
  },
} as const;

const forkRefusals = ownRefusals(FORK_REFUSALS);
const reloadRefusals = ownRefusals(RELOAD_REFUSALS);

/** The reload the agent never confirmed: its sentence, on the hand route's `504`. */
const RELOAD_NOT_CONFIRMED = 'RELOAD_NOT_CONFIRMED';
const NOT_CONFIRMED_SAYS =
  "The agent didn't confirm the reload. It may still apply, so check before retrying.";

/** The folder a fork may not run in, as the launch place rule and the folder boundary word it. */
const FORK_PLACE_REFUSED = 'FORK_PLACE_REFUSED';

/** The problems a refused place answers with, and the status the hand route sent each on. */
const PLACE_STATUS = {
  invalid_request: 400,
  desk_not_own: 403,
  forbidden: 403,
  outside_boundary: 403,
  protected_folder: 403,
} as const;

const PlaceProblemSchema = z.object({
  problem: z.object({
    code: z.enum(
      Object.keys(PLACE_STATUS) as [keyof typeof PLACE_STATUS, ...(keyof typeof PLACE_STATUS)[]]
    ),
    detail: z.string().min(1).max(500),
  }),
});

/** Read a refused place back for the mount (`httpErrors.rebuilds`). */
function refusedPlace(payload: unknown): RebuiltRefusal | undefined {
  const read = PlaceProblemSchema.safeParse(payload);
  if (!read.success) return undefined;
  const { code, detail } = read.data.problem;
  return { status: PLACE_STATUS[code], code, detail };
}

/** What a fork asks this computer for, once the chat checks passed. */
interface ForkAsk {
  /** Who is forking, which decides where the new chat may run. */
  readonly launcher: ForkLauncher;
  /** Why the caller may not name a folder, if this call carries an answer about its caller. */
  readonly folderRefusal: ForkFolderRefusal | undefined;
  /** The folder the caller named, if any. */
  readonly cwd: string | undefined;
  /** How much of the chat to copy, and what to call the copy. */
  readonly request: ForkSessionRequest;
}

/** What the process doors ask this computer: the hand routes' bodies. */
export interface ChatProcessControl {
  /**
   * Whether this caller may read the chat: the session read guard's rule.
   *
   * @param context - Who calls.
   * @param chatId - A chat id that parsed.
   */
  mayReadChat(context: CapabilityHandlerContext, chatId: string): boolean;
  /**
   * Copy a chat into a new one, where its caller may start one.
   *
   * @param chatId - A chat id that parsed.
   * @param ask - Who, where and how much.
   */
  fork(
    chatId: string,
    ask: ForkAsk
  ): Promise<
    | Session
    | { readonly refused: keyof typeof FORK_REFUSALS }
    | { readonly refused: 'place'; readonly problem: Problem }
    | ChatDetailRefusal
  >;
  /**
   * Have the chat's running agent read its plugins from disk again.
   *
   * @param chatId - A chat id that parsed.
   */
  reloadPlugins(
    chatId: string
  ): Promise<
    | ReloadPluginsResult
    | { readonly refused: keyof typeof RELOAD_REFUSALS | 'not-confirmed' }
    | ChatDetailRefusal
  >;
  /**
   * Run the message held for the agent's background work now, ending that work.
   *
   * @param chatId - A chat id that parsed.
   */
  switchNow(chatId: string): Promise<{ readonly switched: boolean } | ChatDetailRefusal>;
}

/** Set by the session routes; absent, every call says chats are not ready yet. */
let control: ChatProcessControl | undefined;

/**
 * Teach the process doors where to act.
 *
 * @param next - The doors' work; `undefined` leaves calls answering that chats are not ready.
 */
export function setChatProcessControl(next: ChatProcessControl | undefined): void {
  control = next;
}

/** The work, or the refusal for a server that has not wired it. */
function controlOf(): ChatProcessControl {
  if (!control) {
    throw new CapabilityToolError({ code: 'TURNS_UNAVAILABLE', error: SAYS.turnsNotReady });
  }
  return control;
}

/** Whether a table of refusals has this one. */
function isIn<T extends object>(table: T, refused: string): refused is keyof T & string {
  return Object.hasOwn(table, refused);
}

const ChatIdField = z.string().describe('The chat, by its session id.');

/** A chat's program that is not here, as every chat door documents it. */
const PROGRAM_GONE = {
  503: {
    description:
      '`runtime_not_available`: the chat’s program is not running here, or ' +
      '`temporarily_unavailable`: chats can’t be read right now.',
  },
} as const;
const BAD_ID = { description: '`invalid_request`: the chat id is not valid.' };
const UNREADABLE = {
  description: '`session_not_found`: no such chat, or an agent caller may not read it.',
};
const AMBIGUOUS = { description: '`conflict`: the chat id matches more than one chat.' };

const forkCapability = defineCapability({
  id: 'sessions.fork',
  title: 'Fork a chat into a new one',
  description:
    'Copies the chat into a new, separate chat, whole or up to `upToMessageId`. It runs in ' +
    'the folder `cwd` names, else a verified agent’s own folder, else the server’s default, ' +
    'and only where the caller may start a chat. An agent forks only a chat it may read.',
  tier: 'act',
  area: null,
  areaNote: 'a copy of a chat the caller may read, in a folder it may already start a chat in',
  input: z.object({
    id: ChatIdField,
    cwd: z.string().optional().describe('The folder the new chat runs in.'),
    // The body as it arrives: read through `ForkSessionRequestSchema` after the chat checks.
    request: z
      .unknown()
      .optional()
      .describe('How much to copy and the copy’s title. `{}` forks the whole chat.'),
  }),
  httpBody: ForkSessionRequestSchema,
  output: SessionSchema,
  surfaces: {
    http: {
      method: 'post',
      path: '/api/sessions/{sessionId}/fork',
      params: { sessionId: 'id' },
      query: ['cwd'],
      bodyField: 'request',
      success: 201,
      callerFacts: ['launcher', 'turnLaunch'],
      stability: 'stable',
    },
  },
  network: 'handler-rules',
  httpErrors: {
    ...UNEXPECTED_FAULT_ERRORS,
    ...forkRefusals.httpErrors,
    400: {
      description:
        '`invalid_request`: the chat id is not valid, the body failed its checks, or the ' +
        'folder’s path has a character paths can’t hold.',
    },
    403: {
      description:
        '`outside_boundary` (the folder is outside the ones DorkOS may use), `forbidden` ' +
        '(DorkOS may not read the folder), `protected_folder` (the folder holds private ' +
        'files), or `desk_not_own` (the caller may not start a chat there).',
      rebuilds: { [FORK_PLACE_REFUSED]: refusedPlace },
    },
    409: AMBIGUOUS,
    500: {
      description: '`internal_error`: the fork failed.',
      says: {
        ...UNEXPECTED_FAULT_ERRORS[500].says,
        ...forkRefusals.httpErrors[500]?.says,
      },
    },
    ...PROGRAM_GONE,
  },
  invoke: async (_deps, input, context) => {
    const work = controlOf();
    const chatId = readableChatId(input.id, context, work);
    const request = ForkSessionRequestSchema.parse(input.request);
    const answer = await orUnexpectedFault('sessions.fork', () =>
      work.fork(chatId, {
        // A call that carries no answer about its caller is nobody DorkOS can name.
        launcher: context.request?.callerFacts?.launcher ?? { kind: 'unidentified' },
        folderRefusal: context.request?.callerFacts?.turnLaunch?.folderRefusal,
        cwd: input.cwd || undefined,
        request,
      })
    );
    if (!('refused' in answer)) return answer;
    if (answer.refused === 'place') {
      const { code, detail } = answer.problem;
      throw new CapabilityToolError({
        code: FORK_PLACE_REFUSED,
        error: detail ?? 'A chat can’t start there.',
        problem: { code, detail },
      });
    }
    if (isIn(FORK_REFUSALS, answer.refused)) throw forkRefusals.refuse(answer.refused);
    throw chatDetailRefusalError(answer as ChatDetailRefusal);
  },
});

const reloadPluginsCapability = defineCapability({
  id: 'sessions.reload_plugins',
  title: 'Reload a chat’s plugins from disk',
  description:
    'Asks the chat’s running agent to read its plugins and commands again, and answers what ' +
    'it loaded. Takes no body. The chat needs a running agent, so send a message first. An ' +
    'agent reloads only a chat it may read.',
  tier: 'act',
  area: null,
  areaNote: 'reading again what the chat’s own program already loads',
  input: z.object({ id: ChatIdField }),
  output: ReloadPluginsResultSchema,
  surfaces: {
    http: {
      method: 'post',
      path: '/api/sessions/{sessionId}/reload-plugins',
      params: { sessionId: 'id' },
      stability: 'stable',
    },
  },
  network: 'handler-rules',
  httpErrors: {
    ...reloadRefusals.httpErrors,
    400: BAD_ID,
    404: UNREADABLE,
    500: {
      description: '`internal_error`: the reload failed.',
      says: {
        ...UNEXPECTED_FAULT_ERRORS[500].says,
        ...reloadRefusals.httpErrors[500]?.says,
      },
    },
    ...PROGRAM_GONE,
    504: {
      description:
        '`temporarily_unavailable`: the agent didn’t confirm the reload. It may still apply, ' +
        'so check before retrying.',
      rebuilds: {
        [RELOAD_NOT_CONFIRMED]: () => ({
          status: 504,
          code: 'temporarily_unavailable',
          detail: NOT_CONFIRMED_SAYS,
        }),
      },
    },
  },
  invoke: async (_deps, input, context) => {
    const work = controlOf();
    const chatId = readableChatId(input.id, context, work);
    const answer = await orUnexpectedFault('sessions.reload_plugins', () =>
      work.reloadPlugins(chatId)
    );
    if (!('refused' in answer)) return answer;
    if (answer.refused === 'not-confirmed') {
      throw new CapabilityToolError({ code: RELOAD_NOT_CONFIRMED, error: NOT_CONFIRMED_SAYS });
    }
    if (isIn(RELOAD_REFUSALS, answer.refused)) throw reloadRefusals.refuse(answer.refused);
    throw chatDetailRefusalError(answer as ChatDetailRefusal);
  },
});

const switchNowCapability = defineCapability({
  id: 'sessions.switch_now',
  title: 'Switch now: run the waiting message, ending background work',
  description:
    'A message held while the agent finishes background work runs now, and that work ends. ' +
    'Only the owner of this DorkOS may do this. Takes no body. `switched: false` means no ' +
    'agent was running, which is a normal answer: the held message is already on its way.',
  tier: 'act',
  area: null,
  areaNote: 'the owner’s own say-so to end an agent’s work; agents never do',
  input: z.object({ id: ChatIdField }),
  output: z.object({ switched: z.boolean().describe('Whether a running agent was switched.') }),
  surfaces: {
    http: {
      method: 'post',
      path: '/api/sessions/{sessionId}/process/switch',
      params: { sessionId: 'id' },
      stability: 'stable',
      audience: 'person',
      callerBar: 'account-owner',
      accountOwnerCopy: {
        personOnly: 'Only you can switch now, from the DorkOS app.',
        ownerOnly: 'Only the owner of this DorkOS can switch a chat now.',
      },
    },
  },
  network: 'handler-rules',
  httpErrors: {
    400: BAD_ID,
    404: UNREADABLE,
    409: AMBIGUOUS,
    ...UNEXPECTED_FAULT_ERRORS,
    ...PROGRAM_GONE,
  },
  invoke: async (_deps, input, context) => {
    const work = controlOf();
    const chatId = readableChatId(input.id, context, work);
    const answer = await orUnexpectedFault('sessions.switch_now', () => work.switchNow(chatId));
    if ('refused' in answer) throw chatDetailRefusalError(answer);
    return answer;
  },
});

/** The process doors on the capability mount, joined to the window doors' domain. */
export const chatProcessCapabilities: readonly CapabilityDefinition[] = [
  forkCapability,
  reloadPluginsCapability,
  switchNowCapability,
];
