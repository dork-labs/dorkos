/**
 * Sending a chat a message, and starting a new chat with its first one, as the capability the
 * mount serves on `POST /api/sessions/{sessionId}/messages` (ADR-0264, DOR-4978).
 *
 * It accepts a message and never waits for the chat to be free: the message starts a turn now or
 * joins the chat's durable queue, and everything after that arrives on the chat's event stream.
 * An id nobody started is `404` unless the message says `create: true` (DOR-2712).
 *
 * ## Who may call it
 *
 * Whoever may read the chat, with the session read guard folded in. Starting a chat is not reading
 * one, so `create: true` under an id no chat has passes too; one that exists is checked like any
 * other. An app window whose person has no session yet is asked for one first (DOR-3330). The turn
 * runs under what its caller carries (`turnLaunch.launchOf`): the network hold, an agent's marks and
 * place, a key's own level, and the Direct chat bound, so a key sends at any level and its turn is
 * held to it. A key that may reach only its own chats never opens one by a name it chose
 * (`lib/program-reach/chat-doors.ts`).
 * Naming DorkOS credits needs the install's owner (DOR-2652), and naming a DorkOS model account
 * needs whoever may change the model setup.
 *
 * The person's own message leaves no audit row (`personCallsUnrecorded`): the chat keeps it. An
 * agent's and a key's leave one, with none of the words.
 *
 * The work runs on the computer side and is wired in by the session routes
 * ({@link setSendMessageControl}); it answers a refusal as the problem to send.
 *
 * @module services/core/runtime-doors/chat-turns/send-message-capability
 */
import { z } from 'zod';
import { CREDITS_ACCOUNT_ID } from '@dorkos/shared/account-usage';
import { problemBody } from '@dorkos/http-kit';
import type { Problem } from '@dorkos/shared/problem';
import {
  SendMessageRequestSchema,
  SendMessageResponseSchema,
  type SendMessageRequest,
  type SendMessageResponse,
} from '@dorkos/shared/schemas';

import { CapabilityToolError, defineCapability } from '../../capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../../capabilities/index.js';
import type { HttpCallerFacts } from '../../capabilities/context/caller-facts.js';
import { readableChatId } from '../chat-detail-capabilities.js';
import { CHAT_PROBLEM_REBUILDS, chatProblemError } from '../chat-writes/chat-problem-refusal.js';
import { RUNTIME_READ_SENTENCES as SAYS } from '../runtime-read-refusals.js';

/** What the send reads of its caller; each is worked out by the server from the real request. */
const SENDER_FACTS = [
  'turnLaunch',
  'personSession',
  'personChat',
  'clientIdAsSent',
  'commandScope',
  'workspaceCaller',
  'modelSettings',
  'creditsChoice',
  'messageSender',
] as const;

/** Who sent a message: every fact but the window's id is always there over HTTP. */
export type MessageSender = Required<
  Pick<HttpCallerFacts, Exclude<(typeof SENDER_FACTS)[number], 'clientIdAsSent'>>
>;

/** One message, as the computer side takes it. */
export interface MessageToSend {
  /** A chat id that parsed, for a chat the caller may read. */
  readonly chatId: string;
  /** The message, as sent. */
  readonly request: SendMessageRequest;
  /** The app window that sent it, when it named one. */
  readonly windowId?: string;
  /** Who sent it, and what holds their turn. */
  readonly launch: ReturnType<MessageSender['turnLaunch']['launchOf']>;
  readonly sender: MessageSender;
}

/** What sending asks this computer. */
export interface SendMessageControl {
  /**
   * Whether this caller may read the chat: the session read guard's rule.
   *
   * @param context - Who calls.
   * @param chatId - A chat id that parsed.
   */
  mayReadChat(context: CapabilityHandlerContext, chatId: string): boolean;
  /**
   * Why this caller may not name these folders for the chat, or `undefined`: a program's key
   * without files names only a registered agent's (`routes/key-folder.ts`).
   *
   * @param launch - The caller's own folder rule.
   * @param chatId - A chat id that parsed.
   * @param folders - The folders the message names; an absent one is skipped.
   */
  folderRefusal(
    launch: MessageSender['turnLaunch'],
    chatId: string,
    folders: readonly (string | undefined)[]
  ): Promise<Problem | undefined>;
  /**
   * Whether no chat has this id, and none is being set up under it. A lookup that fails counts as
   * a chat that exists, and so does a chat that stays on another computer, so the read check
   * decides.
   *
   * @param chatId - A chat id that parsed.
   * @param cwd - The folder the message names, where a chat no list holds may stand.
   */
  isUnusedId(chatId: string, cwd: string | undefined): Promise<boolean>;
  /**
   * Take the message, or say why not: no such chat, a place its caller may not choose, an account
   * that is out.
   *
   * @param message - The checked message.
   */
  send(message: MessageToSend): Promise<SendMessageResponse | { readonly refused: Problem }>;
}

/** Set by the session routes; absent, every call says chats are not ready yet. */
let control: SendMessageControl | undefined;

/**
 * Teach sending where to go.
 *
 * @param next - The send's work; `undefined` leaves the call answering that chats are not ready.
 */
export function setSendMessageControl(next: SendMessageControl | undefined): void {
  control = next;
}

/** What naming DorkOS credits for a new chat says to a caller that is not the owner. */
const RUN_ON_CREDITS = {
  person_only: 'Only you can run a chat on your DorkOS credits, from the DorkOS app.',
  owner_only: 'Only the owner of this DorkOS can run a chat on DorkOS credits.',
} as const;

/**
 * Refuse an account the caller may not name. DorkOS credits spend the DorkOS account's money, so
 * only the owner of this DorkOS names them; a `doe:` account is a model setup choice. Any other
 * account, or none, is the runtime's own business and stays open.
 *
 * @param account - The account the message names.
 * @param sender - Who sent it.
 */
function refuseAccount(account: string | undefined, sender: MessageSender): void {
  if (account === CREDITS_ACCOUNT_ID) {
    const code = sender.creditsChoice.refusal();
    if (code) throw chatProblemError(problemBody(code, { detail: RUN_ON_CREDITS[code] }));
  }
  if (account?.startsWith('doe:')) {
    const refusal = sender.modelSettings.refusal();
    if (refusal) throw chatProblemError(refusal);
  }
}

/**
 * Who sent the message. A call with no request (in-process) has none, and sends nothing.
 *
 * @param facts - The declared answers about the caller.
 */
function senderOf(facts: HttpCallerFacts | undefined): MessageSender {
  const { turnLaunch, personSession, personChat, commandScope } = facts ?? {};
  const { workspaceCaller, modelSettings, creditsChoice, messageSender } = facts ?? {};
  if (
    !turnLaunch ||
    !personSession ||
    !personChat ||
    !commandScope ||
    !workspaceCaller ||
    !modelSettings ||
    !creditsChoice ||
    !messageSender
  ) {
    throw new Error('A message was sent with no caller.');
  }
  return {
    turnLaunch,
    personSession,
    personChat,
    commandScope,
    workspaceCaller,
    modelSettings,
    creditsChoice,
    messageSender,
  };
}

/** Reads the id alone; the send then asks whether its caller may read the chat, or start it. */
const ANY_CHAT = { mayReadChat: () => true };

/** `sessions.send_message`: a message to a chat, or the first one of a new chat. */
export const sendMessageCapability = defineCapability({
  id: 'sessions.send_message',
  title: 'Send a chat a message',
  description:
    'ACCEPTS a message and returns immediately: it does NOT stream tokens (ADR-0264) and does ' +
    'NOT wait for the session to be free. If the session is idle the turn starts now; if a turn ' +
    'is already running the message joins the session queue and runs when that turn ends. Either ' +
    'way the events are delivered solely on the durable `GET /api/sessions/{sessionId}/events` ' +
    'stream (the single delivery path); `turn_start` there is the only signal that THIS message ' +
    'actually started running. The `202` body cannot say which of the two happened: ' +
    '`queuePosition` reads `1` both when the turn started immediately and when the message ' +
    'became the sole entry in a queue behind a still-running turn, and `outcome` carries the ' +
    'requested and applied disposition (queue/steer/stage), not whether a turn began. A busy ' +
    'session is never a `409` here: read and edit what is waiting through ' +
    '`/api/sessions/{sessionId}/queue`. An id this server does not know is a `404 ' +
    'session_not_found` and starts nothing, unless the body sends `create: true`, which starts a ' +
    'new session under that id (and is harmless on one that exists). The `202` also carries the ' +
    'CANONICAL session id. A new Claude Code session keeps the id it was started under; a ' +
    'runtime that names its own sessions may answer with another, and the client re-keys its URL ' +
    'and `/events` subscription to it. To avoid missing the turn, a client should be subscribed ' +
    'to `/events` before (or concurrently with) this POST.',
  tier: 'act',
  area: null,
  areaNote: 'the turn it starts is held to what its caller carries',
  network: 'handler-rules',
  personCallsUnrecorded: true,
  input: z.object({
    id: z.string().describe('The chat, by its session id.'),
    ...SendMessageRequestSchema.shape,
  }),
  output: SendMessageResponseSchema,
  surfaces: {
    http: {
      method: 'post',
      path: '/api/sessions/{sessionId}/messages',
      stability: 'stable',
      params: { sessionId: 'id' },
      success: 202,
      callerFacts: SENDER_FACTS,
    },
  },
  httpErrors: {
    400: {
      description:
        '`invalid_request`: the chat id or the message is not valid, or it names no registered ' +
        'agent.',
    },
    403: {
      description:
        'Nothing started. The message names DorkOS credits (`account: "dorkos-credits"`) and the ' +
        'caller is not the owner of this DorkOS (`person_only`, `owner_only`); or a caller other ' +
        "than the person named another agent's folder, home or chat, or a caller DorkOS cannot " +
        "name named any agent's (`desk_not_own`); or the turn would run in a folder DorkOS " +
        'protects (`protected_folder`).',
    },
    404: {
      description:
        'Nothing started. No session has this id and the body did not send `create: true`, or ' +
        'an agent caller may not read it (`session_not_found`); or the exact restored draft is ' +
        'gone (`queued_message_not_found`).',
      rebuilds: CHAT_PROBLEM_REBUILDS,
    },
    409: {
      description:
        'Refused before anything started, for where the turn would run (`desk_not_own`: inside ' +
        "a room's files, or a room's agent outside its own folder; `room_session_moved`: a room " +
        "conversation its runtime keeps inside the room's files), because " +
        'the account may not work in this project (`account_not_allowed_here`, whose body also ' +
        'names `projectName` and `accountId`), because the agent is paused (`agent_paused`, ' +
        'whose body also names `agentId`), because the installed command the message runs is ' +
        'gone or changed (`package_command_unavailable`), because the account an open chat ' +
        'runs on is out of usage (`conflict`; the chat then holds a usage limit that offers ' +
        'continuing on another account, or waiting), or because the chat stays on a computer ' +
        'its agent has left (`conflict`). The body says what to do instead.',
    },
    500: { description: '`internal_error`: something failed. The server log says why.' },
    503: {
      description:
        '`temporarily_unavailable`: DorkOS is still starting, or the chat could not take a ' +
        'restored command draft right now.',
    },
  },
  invoke: async (_deps, input, context) => {
    if (!control) {
      throw new CapabilityToolError({ code: 'TURNS_UNAVAILABLE', error: SAYS.turnsNotReady });
    }
    const facts = context.request?.callerFacts;
    const sender = senderOf(facts);
    const { id, ...request } = input;
    // The id's own check first, so an id that does not parse is never looked up.
    const chatId = readableChatId(id, context, ANY_CHAT);
    // Asked before anything looks in a folder the message names.
    const named = [request.cwd, request.agentPath];
    const folderRefused = await control.folderRefusal(sender.turnLaunch, chatId, named);
    if (folderRefused) throw chatProblemError(folderRefused);
    if (!(request.create === true && (await control.isUnusedId(chatId, request.cwd)))) {
      readableChatId(id, context, control);
    }
    if (sender.personSession.missing('window')) {
      throw new CapabilityToolError({
        code: 'SESSION_REQUIRED',
        error: 'Enter your password to confirm it’s you, then try again.',
      });
    }
    refuseAccount(request.account, sender);
    const answer = await control.send({
      chatId,
      request,
      ...(facts?.clientIdAsSent && { windowId: facts.clientIdAsSent }),
      launch: sender.turnLaunch.launchOf(chatId),
      sender,
    });
    if ('refused' in answer) throw chatProblemError(answer.refused);
    return answer;
  },
});
