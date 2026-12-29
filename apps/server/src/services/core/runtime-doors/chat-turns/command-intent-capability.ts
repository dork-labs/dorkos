/**
 * Running a chat command the runtime fulfils (currently `compact`), as the capability the mount
 * serves on `POST /api/sessions/{sessionId}/command-intents/{intent}` (DOR-109, DOR-4978,
 * ADR-0273/ADR-0264).
 *
 * The client-native commands (`clear`, `context`) never reach the server. This one checks the
 * command against the runtime-fulfilled set, then asks the chat's runtime whether it can: one
 * that cannot is an honest `422`, and its adapter is never called. A command operates on live
 * context, so a chat that exists nowhere is `404`; nothing here makes a chat.
 *
 * ## Who may call it
 *
 * Whoever may read the chat, with the session read guard folded in. The turn runs under what its
 * caller carries (`turnLaunch.launchOf`): the network hold, an agent's marks, a key's own level,
 * and the Direct chat bound. A key needs Full autonomy to call it at all.
 *
 * The work runs on the computer side and is wired in by the session routes
 * ({@link setCommandIntentControl}); it answers a refusal as the problem the hand route sent.
 *
 * @module services/core/runtime-doors/chat-turns/command-intent-capability
 */
import { z } from 'zod';
import { problemBody } from '@dorkos/http-kit';
import { COMMAND_INTENTS, type RuntimeCommandIntentId } from '@dorkos/shared/command-intents';
import type { Problem } from '@dorkos/shared/problem';
import { SessionTriggerResponseSchema, type SessionTriggerResponse } from '@dorkos/shared/schemas';

import { CapabilityToolError, defineCapability } from '../../capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../../capabilities/index.js';
import type { HttpCallerFacts } from '../../capabilities/context/caller-facts.js';
import { readableChatId } from '../chat-detail-capabilities.js';
import { CHAT_PROBLEM_REBUILDS, chatProblemError } from '../chat-writes/chat-problem-refusal.js';
import { RUNTIME_READ_SENTENCES as SAYS } from '../runtime-read-refusals.js';

/** One checked command, as the computer side runs it. */
export interface CommandIntentCall {
  /** A chat id that parsed, for a chat the caller may read. */
  readonly chatId: string;
  /** The command, from the runtime-fulfilled set. */
  readonly intent: RuntimeCommandIntentId;
  /** What the person typed after it, when they typed anything. */
  readonly instructions?: string;
  /** The app window that asked, when it named one. */
  readonly windowId?: string;
  /** Who asked, and what their turn carries. */
  readonly launch: ReturnType<NonNullable<HttpCallerFacts['turnLaunch']>['launchOf']>;
}

/** What the command asks this computer: the hand route's body. */
export interface CommandIntentControl {
  /**
   * Whether this caller may read the chat: the session read guard's rule.
   *
   * @param context - Who calls.
   * @param chatId - A chat id that parsed.
   */
  mayReadChat(context: CapabilityHandlerContext, chatId: string): boolean;
  /**
   * Start the command in the chat, or say why not.
   *
   * @param call - The checked command.
   */
  run(call: CommandIntentCall): Promise<SessionTriggerResponse | { readonly refused: Problem }>;
}

/** Set by the session routes; absent, every call says chats are not ready yet. */
let control: CommandIntentControl | undefined;

/**
 * Teach the command where to run.
 *
 * @param next - The command's work; `undefined` leaves the call answering that chats are not ready.
 */
export function setCommandIntentControl(next: CommandIntentControl | undefined): void {
  control = next;
}

/** The optional body: what the person typed after the command (`/compact focus on the API`). */
const CommandIntentBodySchema = z
  .object({
    instructions: z
      .string()
      .optional()
      .describe('What the person typed after the command. A runtime that takes none ignores it.'),
  })
  .optional();

/** `sessions.run_command_intent`: start a runtime's own command, such as `/compact`, in a chat. */
export const runCommandIntentCapability = defineCapability({
  id: 'sessions.run_command_intent',
  title: 'Run a chat command, such as /compact',
  description:
    'TRIGGERS a RUNTIME-fulfilled command (currently `compact`) and returns at once. The ' +
    'runtime expands the neutral command into its own mechanism (Claude: bare `/compact`; ' +
    'OpenCode: `session.summarize`), and the outcome is delivered only on the durable ' +
    '`GET /api/sessions/{sessionId}/events` stream (such as a `compact_boundary`), NOT in this ' +
    'answer. The client-native commands (`clear`, `context`) never reach this route. A runtime ' +
    'that does not support the command answers `422` and is never called. Unlike a message, ' +
    'which queues, this answers `409` `session_locked` when a turn is already running: a ' +
    "command is not a person's words, so it is refused rather than queued.",
  tier: 'act',
  area: null,
  areaNote: 'the turn it starts is held to what its caller carries',
  network: 'handler-rules',
  input: z.object({
    id: z.string().describe('The chat, by its session id.'),
    intent: z.string().describe('The command. Currently only `compact`.'),
    // As sent: read through the schema after the id and the command, as the hand route read it.
    details: z.unknown().optional(),
  }),
  httpBody: CommandIntentBodySchema,
  output: SessionTriggerResponseSchema,
  surfaces: {
    http: {
      method: 'post',
      path: '/api/sessions/{sessionId}/command-intents/{intent}',
      params: { sessionId: 'id' },
      bodyField: 'details',
      success: 202,
      callerFacts: ['turnLaunch', 'clientIdAsSent'],
    },
  },
  httpErrors: {
    400: { description: '`invalid_request`: the chat id or the body is not valid.' },
    404: {
      description: '`session_not_found`: no such chat, or an agent caller may not read it.',
    },
    409: {
      description:
        '`session_locked`: a reply is running (`lockedBy`, `lockedAt`); `agent_paused`: the ' +
        'chat’s agent is paused (`agentId`); `conflict`: its account is out of usage.',
    },
    422: {
      description:
        '`invalid_request`: no such command; `not_supported`: the chat’s runtime has none.',
      rebuilds: CHAT_PROBLEM_REBUILDS,
    },
    500: { description: '`internal_error`: something failed. The server log says why.' },
    503: {
      description:
        '`temporarily_unavailable`: DorkOS is still starting, or this computer runs all it can.',
    },
  },
  invoke: async (_deps, input, context) => {
    if (!control) {
      throw new CapabilityToolError({ code: 'TURNS_UNAVAILABLE', error: SAYS.turnsNotReady });
    }
    const chatId = readableChatId(input.id, context, control);
    const known = COMMAND_INTENTS.find(
      (intent) => intent.id === input.intent && intent.fulfillment === 'runtime'
    );
    if (!known) {
      throw chatProblemError(
        problemBody('invalid_request', {
          detail: `Unknown command intent: ${input.intent}`,
          status: 422,
        })
      );
    }
    const instructions = CommandIntentBodySchema.parse(input.details)?.instructions;
    const facts = context.request?.callerFacts;
    // Never a call over HTTP: one that cannot say what its turn carries starts nothing.
    if (!facts?.turnLaunch) throw new Error('A chat command was asked for with no caller.');
    const answer = await control.run({
      chatId,
      intent: known.id as RuntimeCommandIntentId,
      ...(instructions !== undefined && { instructions }),
      ...(facts.clientIdAsSent && { windowId: facts.clientIdAsSent }),
      launch: facts.turnLaunch.launchOf(chatId),
    });
    if ('refused' in answer) throw chatProblemError(answer.refused);
    return answer;
  },
});
