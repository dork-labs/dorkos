/**
 * What answering a prompt a chat's turn is waiting on does on this computer, behind
 * `sessions.answer_ask` (`runtime-doors/chat-turns/answer-ask-capability.ts`), which checks who
 * answers, the chat id and the body first. One door takes every kind the body names (`approve`,
 * `deny`, `approve-batch`, `deny-batch`, `answer`, `elicitation`; DOR-4982), and this names who
 * answered on the receipt (DOR-2335).
 *
 * @module routes/session-answers
 */
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { Problem } from '@dorkos/shared/problem';
import type { SessionAnswerRequest } from '@dorkos/shared/schemas';
import { problemBody } from '@dorkos/http-kit';
import { logger } from '../lib/logger.js';
import { APPROVAL_YES_NOT_FROM_NETWORK } from '../services/core/approvals/model/approval-answer-policy.js';
import { sealHeldState } from '../services/core/capabilities/capability-definition.js';
import type {
  AnswerAskControl,
  AnswerCaller,
  AskAnswered,
} from '../services/core/runtime-doors/chat-turns/answer-ask-capability.js';
import { getUserById, readOwnerAccount } from '../services/core/auth/index.js';
import { configManager } from '../services/core/config-manager.js';
import { runtimeRegistry } from '../services/core/runtime-registry.js';
import {
  answerChatTurn,
  answersOnAnotherComputer,
} from '../services/runs/intents/answer-chat-turn.js';
import { resolveAnswererName } from '../services/identity/operator-profile.js';
import { chainAnswered, type ChatWorkRefusal } from './chat-work-answer.js';
import {
  refuseDenyReason,
  refuseTypedAnswers,
  refuseTypedElicitation,
} from './session-answer-network.js';
import { pendingToolApprovalHash, toolApprovalStatement } from './tool-approval-step-up.js';

/**
 * What to call whoever is answering, so the receipt in every OTHER window can
 * name them instead of saying only "Already answered at 2:01".
 *
 * Runs only after the capability's person check has already decided the caller
 * is a person, which is what makes the answer honest: this resolves a NAME, not
 * an identity, and would be a claim about who acted if anything else could get
 * this far.
 *
 * The name is read here rather than sent by the client for the same reason a
 * room's author is (`routes/room-caller.ts`): a caller that could name itself
 * could sign somebody else's decision. Under login-on that is the signed-in
 * account; with login off it is whoever owns this install, and on an install
 * with no accounts at all it is the name the person told DorkOS to call them.
 * When none of those exists there is nothing honest to print, and the receipt
 * falls back to the unnamed sentence.
 *
 * **This install has exactly one person in it** (ADR 260727-184933 D6), so the
 * name is that person's however they reached the app. It becomes a real
 * lookup the day DorkOS has more than one, which is the same day the Ask needs
 * a per-caller entitlement filter.
 *
 * @param userId - The account the session gate resolved, if any.
 * @returns The answerer, as the `answeredBy` option the runtime takes: empty
 *   when no name is known or the lookup failed.
 */
function answeredBy(userId: string | undefined): { answeredBy?: string } {
  try {
    const name = resolveAnswererName({
      // Read with its email either way, so a name that is only the email is
      // ignored rather than printed (DOR-2964).
      account: () => {
        const id = userId ?? readOwnerAccount()?.id;
        return id ? getUserById(id) : null;
      },
      configDisplayName: () => configManager.get('profile')?.displayName ?? null,
    });
    return name ? { answeredBy: name } : {};
  } catch (err) {
    // Two disk reads for a cosmetic label sit inside the path that decides
    // whether a tool runs. A locked database or an unreadable config must cost
    // the receipt its name, never the person their answer, so the throw is
    // swallowed here rather than 500ing an approve.
    logger.warn('[POST /answer] could not resolve who is answering; the receipt goes unnamed', {
      error: err instanceof Error ? err.message : String(err),
    });
    return {};
  }
}

/** One kind of answer, as the body names it. */
type AnswerOf<K extends SessionAnswerRequest['kind']> = Extract<SessionAnswerRequest, { kind: K }>;

/** How an answer finds the runtime a chat runs on. */
type ResolveRuntime = (sessionId: string) => Promise<AgentRuntime>;

/** Who answers which chat, once the capability let them. */
interface Answering {
  readonly sessionId: string;
  readonly caller: AnswerCaller;
  readonly runtime: AgentRuntime;
}

/** An answer's refusal, with the problem to send. */
const refused = (problem: Problem): ChatWorkRefusal => ({ refused: problem });

/** A refusal the network hears, in the given words. */
const notFromNetwork = (detail: string): ChatWorkRefusal =>
  refused(problemBody('not_from_network', { detail }));

/** What each kind says when nothing of it waits. */
const NOTHING_PENDING = {
  approval: 'No request is waiting for an answer here.',
  question: 'No question is waiting for an answer here.',
  elicitation: 'No form is waiting for an answer here.',
} as const;

/** One answer's outcome: taken, given already by this window or another, or nothing waiting. */
function outcomeOf(
  answered: boolean,
  { runtime, sessionId }: Answering,
  what: keyof typeof NOTHING_PENDING
): AskAnswered | ChatWorkRefusal {
  if (answered) return { ok: true };
  return refused(
    runtime.hasSession(sessionId)
      ? problemBody('already_resolved', {
          detail: 'This was already answered. Nothing else changed.',
        })
      : problemBody('not_found', { detail: NOTHING_PENDING[what] })
  );
}

/**
 * Whether a yes outlives its request. A standing yes never crosses to another computer: there,
 * Always allow is a one-time yes, which grants nothing lasting and so needs no confirmation (W16).
 */
function standingYes(sessionId: string, { alwaysAllow }: AnswerOf<'approve'>): boolean | undefined {
  return answersOnAnotherComputer(sessionId) ? undefined : alwaysAllow;
}

/** `approve`: a yes to one tool call. One the person confirmed runs only on the request they saw. */
async function approveOne(
  answering: Answering,
  answer: AnswerOf<'approve'>,
  heldState: string | undefined
): Promise<AskAnswered | ChatWorkRefusal> {
  const { sessionId, caller, runtime } = answering;
  const { toolCallId, alwaysAllowBreadth } = answer;
  if (heldState !== undefined) {
    const now = pendingToolApprovalHash(sessionId, toolCallId);
    if (now === undefined || sealHeldState(now) !== heldState) {
      return refused(
        problemBody('precondition_failed', {
          detail: 'That confirmation was for a different request. Confirm this one.',
        })
      );
    }
  }
  const approved = await answerChatTurn(
    sessionId,
    toolCallId,
    {
      kind: 'tool',
      approved: true,
      alwaysAllow: standingYes(sessionId, answer),
      ...(alwaysAllowBreadth ? { alwaysAllowBreadth } : {}),
      ...answeredBy(caller.userId),
    },
    runtime
  );
  return outcomeOf(approved, answering, 'approval');
}

/**
 * `deny`: a no to one tool call. Guarded for the same reason as a yes, not as a
 * symmetry: an agent that can deny can suppress a person's decision and bury the
 * card that would have told them. Same argument the capability approvals' deny
 * route makes.
 */
async function denyOne(
  answering: Answering,
  { toolCallId, reason }: AnswerOf<'deny'>
): Promise<AskAnswered | ChatWorkRefusal> {
  const { sessionId, caller, runtime } = answering;
  // A blank field is not a reason. Normalising here keeps every runtime and the
  // receipt copy from having to re-decide what an empty string means.
  const denyReason = reason?.trim() ? reason.trim() : undefined;
  const typed = refuseDenyReason(caller.turnHeld, runtime, sessionId, denyReason);
  if (typed) return notFromNetwork(typed.error);
  const denied = await answerChatTurn(
    sessionId,
    toolCallId,
    { kind: 'tool', approved: false, denyReason, ...answeredBy(caller.userId) },
    runtime
  );
  return outcomeOf(denied, answering, 'approval');
}

/**
 * `approve-batch`, `deny-batch`: several tool calls at once. A batch deny carries
 * no reason, and the UI offers no field for one: "Deny all" answers a stack of
 * unrelated asks at once, so a single sentence would be attached to requests it
 * was never about. Each refusal therefore reports honestly that nobody
 * explained it, and the transcript receipts say so.
 */
async function answerBatch(
  { sessionId, caller, runtime }: Answering,
  { kind, toolCallIds }: AnswerOf<'approve-batch' | 'deny-batch'>
): Promise<AskAnswered> {
  const answerer = answeredBy(caller.userId);
  // One at a time, in order, as the runtime was asked before.
  const results: { toolCallId: string; ok: boolean }[] = [];
  for (const id of toolCallIds) {
    const response = { kind: 'tool', approved: kind === 'approve-batch', ...answerer } as const;
    results.push({ toolCallId: id, ok: await answerChatTurn(sessionId, id, response, runtime) });
  }
  return { results };
}

/**
 * `answer`: answers for AskUserQuestion. A question is answered by a person
 * too: the three kinds of prompt share one bar, because they are one object to
 * whoever is being asked.
 */
async function answerQuestion(
  answering: Answering,
  { toolCallId, answers }: AnswerOf<'answer'>
): Promise<AskAnswered | ChatWorkRefusal> {
  const { sessionId, caller, runtime } = answering;
  const typed = refuseTypedAnswers(caller.turnHeld, runtime, sessionId, toolCallId, answers);
  if (typed) return notFromNetwork(typed.error);
  const ok = await answerChatTurn(
    sessionId,
    toolCallId,
    { kind: 'question', answers, ...answeredBy(caller.userId) },
    runtime
  );
  return outcomeOf(ok, answering, 'question');
}

/** `elicitation`: the response to an MCP server's form. */
async function answerElicitation(
  answering: Answering,
  { interactionId, action, content }: AnswerOf<'elicitation'>
): Promise<AskAnswered | ChatWorkRefusal> {
  const { sessionId, caller, runtime } = answering;
  const typed = refuseTypedElicitation(
    caller.turnHeld,
    runtime,
    sessionId,
    interactionId,
    action,
    content
  );
  if (typed) return notFromNetwork(typed.error);
  const ok = await answerChatTurn(
    sessionId,
    interactionId,
    { kind: 'elicitation', action, content, ...answeredBy(caller.userId) },
    runtime
  );
  return outcomeOf(ok, answering, 'elicitation');
}

/** Why this yes may not be given from where the caller is, or `undefined` to go on. */
function refuseYes(
  answer: SessionAnswerRequest,
  caller: Pick<AnswerCaller, 'fromNetwork' | 'atThisComputer'>
): ChatWorkRefusal | undefined {
  if (answer.kind !== 'approve' && answer.kind !== 'approve-batch') return undefined;
  if (caller.fromNetwork) return notFromNetwork(APPROVAL_YES_NOT_FROM_NETWORK);
  // A remote batch of two or more is refused whole, before anything runs;
  // the app sends remote answers one card at a time. Each is a one-time
  // Allow, which goes straight through like the single answer's.
  if (answer.kind === 'approve-batch' && answer.toolCallIds.length > 1 && !caller.atThisComputer) {
    return refused(problemBody('forbidden', { detail: 'Confirm each request separately.' }));
  }
  return undefined;
}

/**
 * Build the work behind `sessions.answer_ask`. The Ask is reachable from every route in the app,
 * so who may answer it is the capability's, not of where the card happened to be drawn.
 *
 * @param mayReadChat - The session read guard's rule.
 * @param deps - How an answer finds the runtime a chat runs on.
 */
export function answerAskControl(
  mayReadChat: AnswerAskControl['mayReadChat'],
  deps: { resolveRuntime: ResolveRuntime } = {
    resolveRuntime: (sessionId) => runtimeRegistry.resolveForSession(sessionId),
  }
): AnswerAskControl {
  return {
    mayReadChat,
    refuseYes: (answer, caller) => refuseYes(answer, caller)?.refused,
    standing: (chatId, answer) => standingYes(chatId, answer) === true,
    statement: (chatId, answer) => toolApprovalStatement(chatId, answer),
    answer: (chatId, answer, caller, heldState) =>
      chainAnswered('POST', '/api/sessions/:id/answers', async () => {
        const runtime = await deps.resolveRuntime(chatId);
        const answering = { sessionId: chatId, caller, runtime };
        switch (answer.kind) {
          case 'approve':
            return approveOne(answering, answer, heldState);
          case 'deny':
            return denyOne(answering, answer);
          case 'approve-batch':
          case 'deny-batch':
            return answerBatch(answering, answer);
          case 'answer':
            return answerQuestion(answering, answer);
          case 'elicitation':
            return answerElicitation(answering, answer);
        }
      }),
  };
}
