/**
 * Answering what a chat's turn is waiting on, as the capability the mount serves on
 * `POST /api/sessions/{sessionId}/answers` (DOR-4978): a yes or no to a tool call, answers to a
 * question, or an MCP server's form. The body names its `kind` (DOR-4982).
 *
 * What an answer does is in `routes/session-answers.ts`, which the session routes wire in
 * ({@link setAnswerAskControl}).
 *
 * ## Who may answer: a person, in the app
 *
 * An agent never answers any prompt, its own included, and with login on neither does an API key
 * (`http.decisionSubject: 'whether a tool runs'`): an agent legitimately holds one of the person's
 * keys. Broadcasting an ask to every route makes it reachable from everywhere, and _who acted_ is
 * not _who may_ (DOR-609). The check comes before the chat is looked up, so a caller it refuses
 * learns nothing about which chats exist. `services/session/asks/ask-entitlement.ts` states the
 * same rule for every surface that shows an ask, and
 * `services/session/asks/__tests__/ask-answer-conformance.test.ts` holds the two together.
 *
 * ## From away
 *
 * From your network there is no yes at all, and words typed into a turn above the runtime's default
 * are refused; a no always goes through. An Always allow waits for "Confirm it's you" everywhere,
 * bound to the pending request the sheet showed.
 *
 * @module services/core/runtime-doors/chat-turns/answer-ask-capability
 */
import { z } from 'zod';
import { problemBody } from '@dorkos/http-kit';
import type { Problem } from '@dorkos/shared/problem';
import { SessionAnswerRequestSchema, type SessionAnswerRequest } from '@dorkos/shared/schemas';

import {
  CapabilityToolError,
  decisionAuthorityOf,
  defineCapability,
} from '../../capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../../capabilities/index.js';
import type { HoldCall, StepUpStatement } from '../../capabilities/declarations/step-up-hold.js';
import { readableChatId } from '../chat-detail-capabilities.js';
import { CHAT_PROBLEM_REBUILDS, chatProblemError } from '../chat-writes/chat-problem-refusal.js';
import { RUNTIME_READ_SENTENCES as SAYS } from '../runtime-read-refusals.js';

/** What an answer came to. */
const AskAnsweredSchema = z.union([
  z.object({ ok: z.literal(true) }),
  z.object({ results: z.array(z.object({ toolCallId: z.string(), ok: z.boolean() })) }),
]);

/** What an answer came to: taken, or for a batch, which of them were. */
export type AskAnswered = z.infer<typeof AskAnsweredSchema>;

/** A yes to one tool call. */
type Approve = Extract<SessionAnswerRequest, { kind: 'approve' }>;

/** What the server worked out about whoever answers. */
export interface AnswerCaller {
  /** The account the session gate resolved, whose name the receipt carries. */
  readonly userId?: string;
  /** The request came from the network. */
  readonly fromNetwork: boolean;
  /** A message of theirs would be held to the runtime's default (`networkTurnHeld`). */
  readonly turnHeld: boolean;
  /** The request comes from this computer. */
  readonly atThisComputer: boolean;
}

/** What answering asks this computer: the hand route's body. */
export interface AnswerAskControl {
  /**
   * Whether this caller may read the chat: the session read guard's rule.
   *
   * @param context - Who calls.
   * @param chatId - A chat id that parsed.
   */
  mayReadChat(context: CapabilityHandlerContext, chatId: string): boolean;
  /**
   * Why a yes may not be given from where the caller is, or `undefined` to go on.
   *
   * @param answer - The answer, already read through its schema.
   * @param caller - Who answers.
   */
  refuseYes(
    answer: SessionAnswerRequest,
    caller: Pick<AnswerCaller, 'fromNetwork' | 'atThisComputer'>
  ): Problem | undefined;
  /**
   * Whether a yes would outlive the request it answers.
   *
   * @param chatId - A chat id that parsed.
   * @param answer - The yes.
   */
  standing(chatId: string, answer: Approve): boolean;
  /**
   * What the sheet shows for a standing yes, or `undefined` when nothing waits under its id.
   *
   * @param chatId - A chat id that parsed.
   * @param answer - The yes.
   */
  statement(chatId: string, answer: Approve): StepUpStatement | undefined;
  /**
   * Give the answer to the waiting turn, or say why not.
   *
   * @param chatId - A chat id that parsed.
   * @param answer - The answer.
   * @param caller - Who answers.
   * @param heldState - On a confirmed yes, the pending request it was bound to, sealed.
   */
  answer(
    chatId: string,
    answer: SessionAnswerRequest,
    caller: AnswerCaller,
    heldState: string | undefined
  ): Promise<AskAnswered | { readonly refused: Problem }>;
}

/** Set by the session routes; absent, every call says chats are not ready yet. */
let control: AnswerAskControl | undefined;

/**
 * Teach the answer where to go.
 *
 * @param next - The answer's work; `undefined` leaves the call answering that chats are not ready.
 */
export function setAnswerAskControl(next: AnswerAskControl | undefined): void {
  control = next;
}

/** One call, read: its chat, its answer and who gives it. */
interface Asked {
  readonly work: AnswerAskControl;
  readonly chatId: string;
  readonly answer: SessionAnswerRequest;
  readonly caller: Omit<AnswerCaller, 'userId'>;
  /** No owner exists yet, so there is no password to ask for. */
  readonly goesOnWithoutSheet: boolean;
}

/**
 * Read one call, in the order the route always refused in: the chat, the body, then where a yes
 * comes from. The hold runs it first, and again on the confirm, with the confirming caller.
 */
function readAnswer(input: { id: string; answer?: unknown }, call: HoldCall): Asked {
  if (!control) {
    throw new CapabilityToolError({ code: 'TURNS_UNAVAILABLE', error: SAYS.turnsNotReady });
  }
  const request = call.request;
  const facts = request?.callerFacts;
  // Never a call over HTTP: one that cannot say where it comes from answers nothing.
  if (!request || facts?.atThisComputer === undefined || facts.goesOnWithoutSheet === undefined) {
    throw new Error('A chat was answered with no caller.');
  }
  const chatId = readableChatId(input.id, call, control);
  const answer = SessionAnswerRequestSchema.parse(input.answer);
  const caller = {
    fromNetwork: request.fromNetwork,
    turnHeld: request.networkTurnHeld,
    atThisComputer: facts.atThisComputer,
  };
  const refusal = control.refuseYes(answer, caller);
  if (refusal) throw chatProblemError(refusal);
  return {
    work: control,
    chatId,
    answer,
    caller,
    goesOnWithoutSheet: facts.goesOnWithoutSheet,
  };
}

/** `sessions.answer_ask`: answer what a chat's turn is waiting on. */
export const answerAskCapability = defineCapability({
  id: 'sessions.answer_ask',
  title: 'Answer what a chat is waiting on',
  description:
    'One door for every answer: the body names its `kind`. `approve` and `deny` answer one ' +
    'tool call; `approve-batch` and `deny-batch` answer several; `answer` answers an ' +
    'AskUserQuestion; `elicitation` answers an MCP server’s form. A body that mixes two ' +
    'kinds is refused. An Always allow needs fresh confirmation bound to the pending request. ' +
    'Away from this computer, a batch yes of more than one is refused: confirm each request ' +
    'separately. Denying does not ask for confirmation.',
  tier: 'act',
  area: null,
  areaNote: 'a person’s own answer to an agent; agents are refused',
  network: 'handler-rules',
  input: z.object({
    id: z.string().describe('The chat, by its session id.'),
    // As sent: read through `SessionAnswerRequestSchema` after the caller and the id.
    answer: z.unknown().optional(),
  }),
  httpBody: SessionAnswerRequestSchema,
  output: AskAnsweredSchema,
  surfaces: {
    http: {
      method: 'post',
      path: '/api/sessions/{sessionId}/answers',
      stability: 'stable',
      params: { sessionId: 'id' },
      bodyField: 'answer',
      audience: 'person',
      callerBar: 'decision-authority',
      decisionSubject: 'whether a tool runs',
      stepUp: { kind: 'hold' },
      callerFacts: ['atThisComputer', 'goesOnWithoutSheet'],
    },
  },
  stepUpHold: {
    action: 'approval.grant-always',
    readsRequest: true,
    when: (input, _deps, call) => {
      const { work, chatId, answer, goesOnWithoutSheet } = readAnswer(input, call);
      return answer.kind === 'approve' && work.standing(chatId, answer) && !goesOnWithoutSheet;
    },
    statement: (_deps, input, call) => {
      const { work, chatId, answer } = readAnswer(input, call);
      const statement = answer.kind === 'approve' ? work.statement(chatId, answer) : undefined;
      if (!statement) {
        throw chatProblemError(
          problemBody('not_found', { detail: 'No request is waiting for an answer here.' })
        );
      }
      return statement;
    },
  },
  httpErrors: {
    400: { description: '`invalid_request`: the body or the chat id failed its checks.' },
    403: {
      description:
        'Only a person may answer (`person_only`); a yes, or typed words, from the network ' +
        '(`not_from_network`); a remote batch yes of more than one (`forbidden`).',
    },
    404: {
      description:
        '`not_found`: nothing of that kind is waiting for an answer; `session_not_found`: a ' +
        'chat this caller may not read.',
      rebuilds: CHAT_PROBLEM_REBUILDS,
    },
    409: {
      description:
        '`already_resolved`: it was already answered; `conflict`: the chat id matches more than ' +
        'one chat.',
    },
    412: { description: '`precondition_failed`: the request changed while it was confirmed.' },
    500: { description: '`internal_error`: something failed. The server log says why.' },
    503: {
      description:
        '`runtime_not_available`: the chat’s program isn’t running here; ' +
        '`temporarily_unavailable`: chats can’t be read right now.',
    },
  },
  invoke: async (_deps, input, context) => {
    const { work, chatId, answer, caller } = readAnswer(input, context);
    const userId = decisionAuthorityOf(context.personBar)?.userId;
    const outcome = await work.answer(
      chatId,
      answer,
      { ...caller, ...(userId ? { userId } : {}) },
      context.heldState
    );
    if ('refused' in outcome) throw chatProblemError(outcome.refused);
    return outcome;
  },
});
