/**
 * Answering a prompt a session's turn is waiting on: the one answers door,
 * `POST /api/sessions/:id/answers`, whose body names its `kind` (`approve`,
 * `deny`, `approve-batch`, `deny-batch`, `answer`, `elicitation`; DOR-4982),
 * who may answer, and who is named on the receipt (DOR-2335). Split out of
 * `routes/sessions.ts`, which mounts it under `/api/sessions`.
 *
 * @module routes/session-answers
 */
import { refuseApprovalYesFromNetwork } from '../services/core/approvals/model/approval-answer-policy.js';
import { isAtThisComputer } from '../services/core/auth/gate-policy.js';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import {
  holdRemoteToolApproval,
  pendingToolApprovalHash,
  DIFFERENT_TOOL_APPROVAL,
} from './tool-approval-step-up.js';
import { Hono, type Context } from 'hono';
import type { Problem } from '@dorkos/shared/problem';
import { SessionAnswerRequestSchema, type SessionAnswerRequest } from '@dorkos/shared/schemas';
import type { ApiEnv } from '../http/api-chain.js';
import {
  problem,
  problemBody,
  readJsonBody,
  sendProblem,
  validationProblem,
} from '@dorkos/http-kit';
import { honoRequestFacts, type RequestFacts } from '../http/request-facts.js';
import {
  OPERATOR_COOKIE_REQUIRED_CODE,
  readCallerAuthority,
  requireOperatorCookieUnderLogin,
} from '../lib/caller-authority.js';
import { logger } from '../lib/logger.js';
import { refuseStandingYesFromNetwork } from '../services/core/auth/sessions/network-level.js';
import {
  refuseDenyReason,
  refuseTypedAnswers,
  refuseTypedElicitation,
} from './session-answer-network.js';
import { parseSessionId } from '../lib/route-utils.js';
import { invalidSessionId } from './session-route-replies.js';
import { resolveDecisionAuthority } from '../services/core/approvals/index.js';
import { getUserById, readOwnerAccount } from '../services/core/auth/index.js';
import { configManager } from '../services/core/config-manager.js';
import { runtimeRegistry } from '../services/core/runtime-registry.js';
import {
  answerChatTurn,
  answersOnAnotherComputer,
} from '../services/runs/intents/answer-chat-turn.js';
import { resolveAnswererName } from '../services/identity/operator-profile.js';

/**
 * What a caller is told when it tried to answer a prompt without being a person
 * signed in on this machine.
 *
 * Written for whoever ends up reading it, which is often an agent relaying it to
 * a person: it says WHERE the answer has to happen, not which header was
 * missing. A refusal that names a header reads as a hint about how to get around
 * it. The same reasoning, and nearly the same sentence, as the capability
 * approvals' `DECIDE_NEEDS_APP`.
 */
const ANSWERING_NEEDS_APP =
  'A program with an API key can’t answer. Open DorkOS and answer it there.';

/**
 * The problem document for a refusal of the answer bar: signing in, a cookie
 * under login, or anything that is not a person.
 */
function answerRefusal(refusal: { code: string; error: string }): Problem {
  if (refusal.code === 'AUTH_REQUIRED') {
    return problemBody('unauthenticated', { detail: refusal.error });
  }
  if (refusal.code === OPERATOR_COOKIE_REQUIRED_CODE) {
    return problemBody('person_only', { detail: ANSWERING_NEEDS_APP });
  }
  return problemBody('person_only', { detail: refusal.error });
}

/**
 * Refuse anything that is not a person in the app answering for themselves.
 *
 * Every kind of answer was protected by the session gate alone, which was defensible
 * while the only way to reach them was the session you were looking at.
 * Broadcasting the Ask to every route makes them reachable from everywhere, and
 * DOR-609's lesson is that _who acted_ is not _who may_.
 *
 * **Fail-closed and structural.** An agent that presents its identity header can
 * never answer ANY prompt, its own included, because `readCallerAuthority`
 * reports `agentIdentityPresented` for a header that did not even resolve — a
 * revoked token still means a machine is calling. There is therefore no id to
 * compare and no way to spoof one: "the requester never self-approves" is a
 * property of what the path accepts, not a check it runs.
 *
 * Under login-on, a caller holding a per-user API key is refused too. An agent
 * legitimately holds one of the person's keys — it is how a Codex or OpenCode
 * agent reaches the operator surface at all — which is exactly the residual
 * DOR-474 closed for capability approvals and this closes for tool prompts.
 *
 * With login off `requireOperatorCookieUnderLogin` allows, because there is no
 * cookie for anyone to present. That is the named, documented residual, and it
 * is identical to the one capability approvals carry: see
 * `lib/caller-authority.ts`.
 *
 * Composed from shipped pieces, with no new predicate, so "who counts as a
 * person" cannot mean one thing at an approval and another at a tool prompt.
 *
 * ## Its relationship to `askEntitlement`
 *
 * `services/session/asks/ask-entitlement.ts` is the shared statement of who may
 * answer, and every surface that SHOWS an Ask reads it. This guard is not
 * changed to call it and is not given a second gate: under one account an
 * entitlement check behind this bar could never fail, and a check that cannot
 * discriminate is worse than none. What holds the two together instead is
 * `services/session/asks/__tests__/ask-answer-conformance.test.ts`, which drives
 * the same callers through both and fails if they disagree — so the day a
 * second person exists, one of them cannot quietly widen.
 *
 * @param facts - The request's facts, with the session gate's resolved user.
 * @returns `undefined` when the caller may answer, or the problem to answer with.
 */
function requirePersonToAnswer(facts: RequestFacts): Problem | undefined {
  const authority = resolveDecisionAuthority(readCallerAuthority(facts));
  if (!authority.allowed) return answerRefusal(authority);
  const notAPerson = requireOperatorCookieUnderLogin(facts, 'whether a tool runs');
  return notAPerson ? answerRefusal(notAPerson) : undefined;
}

/**
 * What to call whoever is answering, so the receipt in every OTHER window can
 * name them instead of saying only "Already answered at 2:01".
 *
 * Runs only after {@link requirePersonToAnswer} has already decided the caller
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
 * @param facts - The request's facts, with the session gate's resolved user.
 * @returns The answerer, as the `answeredBy` option the runtime takes: empty
 *   when no name is known or the lookup failed.
 */
function answeredBy(facts: RequestFacts): { answeredBy?: string } {
  const { user } = facts;
  try {
    const name = resolveAnswererName({
      // Read with its email either way, so a name that is only the email is
      // ignored rather than printed (DOR-2964).
      account: () => {
        const id = user?.userId ?? readOwnerAccount()?.id;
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

/** What the answers door has read, once the caller may answer and the session id parses. */
interface Answering {
  sessionId: string;
  facts: RequestFacts;
}

/** One kind of answer, as the body names it. */
type AnswerOf<K extends SessionAnswerRequest['kind']> = Extract<SessionAnswerRequest, { kind: K }>;

/** How the door finds the runtime a chat runs on. */
type ResolveRuntime = (sessionId: string) => Promise<AgentRuntime>;

/**
 * Run the answer bar, then read the session id: the order every answer has
 * always been refused in.
 *
 * @returns What the route reads, or the refusal to return.
 */
function startAnswer(c: Context<ApiEnv>): Answering | Response {
  const facts = honoRequestFacts(c);
  const refusal = requirePersonToAnswer(facts);
  if (refusal) return sendProblem(c, refusal);
  const sessionId = parseSessionId(c.req.param('id'));
  if (!sessionId) return invalidSessionId(c);
  return { sessionId, facts };
}

/** The answer was already given, by this window or another. */
const ALREADY_RESOLVED = (): Problem =>
  problemBody('already_resolved', {
    detail: 'This was already answered. Nothing else changed.',
  });

/** Nothing of this kind is waiting on the session. */
const NOTHING_PENDING = (what: 'approval' | 'question' | 'elicitation'): Problem =>
  problemBody('not_found', {
    detail:
      what === 'approval'
        ? 'No request is waiting for an answer here.'
        : what === 'question'
          ? 'No question is waiting for an answer here.'
          : 'No form is waiting for an answer here.',
  });

/**
 * `approve`: a yes to one tool call. Away from this computer it waits for the
 * "Confirm it's you" sheet, bound to the pending request (`holdRemoteToolApproval`).
 */
async function approveOne(
  c: Context<ApiEnv>,
  { sessionId, facts }: Answering,
  { toolCallId, alwaysAllow: asked, alwaysAllowBreadth }: AnswerOf<'approve'>,
  resolveRuntime: ResolveRuntime
): Promise<Response> {
  let alwaysAllow = asked;
  const network = refuseApprovalYesFromNetwork(facts);
  if (network) return problem(c, 'not_from_network', { detail: network.error });
  // A standing yes never crosses to another computer: there, Always allow is a one-time
  // yes, which grants nothing lasting and so needs no confirmation from away (W16).
  if (answersOnAnotherComputer(sessionId)) alwaysAllow = undefined;
  const yes = {
    kind: 'tool',
    approved: true,
    alwaysAllow,
    ...(alwaysAllowBreadth ? { alwaysAllowBreadth } : {}),
  } as const;
  const held = holdRemoteToolApproval(
    c,
    { sessionId, ids: [toolCallId], always: alwaysAllow, breadth: alwaysAllowBreadth },
    async (confirming, hash) => {
      const refused = requirePersonToAnswer(confirming);
      if (refused) return { status: refused.status, body: refused };
      const standing = refuseStandingYesFromNetwork(confirming, alwaysAllow === true);
      if (standing)
        return { status: 403, body: problemBody('not_from_network', { detail: standing.error }) };
      const runtime = await resolveRuntime(sessionId);
      if (pendingToolApprovalHash(sessionId, [toolCallId]) !== hash) return DIFFERENT_TOOL_APPROVAL;
      const approved = await answerChatTurn(
        sessionId,
        toolCallId,
        {
          ...yes,
          ...answeredBy(confirming),
        },
        runtime
      );
      return approved
        ? { status: 200, body: { ok: true } }
        : runtime.hasSession(sessionId)
          ? { status: 409, body: ALREADY_RESOLVED() }
          : { status: 404, body: NOTHING_PENDING('approval') };
    }
  );
  if (held) return held;
  const runtime = await resolveRuntime(sessionId);
  const approved = await answerChatTurn(
    sessionId,
    toolCallId,
    { ...yes, ...answeredBy(facts) },
    runtime
  );
  if (!approved) {
    if (runtime.hasSession(sessionId)) return sendProblem(c, ALREADY_RESOLVED());
    return sendProblem(c, NOTHING_PENDING('approval'));
  }
  return c.json({ ok: true });
}

/**
 * `deny`: a no to one tool call. Guarded for the same reason as a yes, not as a
 * symmetry: an agent that can deny can suppress a person's decision and bury the
 * card that would have told them. Same argument the capability approvals' deny
 * route makes.
 */
async function denyOne(
  c: Context<ApiEnv>,
  { sessionId, facts }: Answering,
  { toolCallId, reason }: AnswerOf<'deny'>,
  resolveRuntime: ResolveRuntime
): Promise<Response> {
  const runtime = await resolveRuntime(sessionId);
  // A blank field is not a reason. Normalising here keeps every runtime and the
  // receipt copy from having to re-decide what an empty string means.
  const denyReason = reason?.trim() ? reason.trim() : undefined;
  const typed = refuseDenyReason(facts, runtime, sessionId, denyReason);
  if (typed) return problem(c, 'not_from_network', { detail: typed.error });
  const denied = await answerChatTurn(
    sessionId,
    toolCallId,
    { kind: 'tool', approved: false, denyReason, ...answeredBy(facts) },
    runtime
  );
  if (!denied) {
    if (runtime.hasSession(sessionId)) return sendProblem(c, ALREADY_RESOLVED());
    return sendProblem(c, NOTHING_PENDING('approval'));
  }
  return c.json({ ok: true });
}

/**
 * `approve-batch`, `deny-batch`: several tool calls at once. A batch deny carries
 * no reason, and the UI offers no field for one: "Deny all" answers a stack of
 * unrelated asks at once, so a single sentence would be attached to requests it
 * was never about. Each refusal therefore reports honestly that nobody
 * explained it, and the transcript receipts say so.
 */
async function answerBatch(
  c: Context<ApiEnv>,
  { sessionId, facts }: Answering,
  { kind, toolCallIds }: AnswerOf<'approve-batch' | 'deny-batch'>,
  resolveRuntime: ResolveRuntime
): Promise<Response> {
  const approved = kind === 'approve-batch';
  if (approved) {
    const network = refuseApprovalYesFromNetwork(facts);
    if (network) return problem(c, 'not_from_network', { detail: network.error });
    // A remote batch of two or more is refused whole, before anything runs;
    // the app sends remote answers one card at a time. Each is a one-time
    // Allow, which goes straight through like the single answer's.
    if (toolCallIds.length > 1 && !isAtThisComputer(facts)) {
      return problem(c, 'forbidden', { detail: 'Confirm each request separately.' });
    }
  }
  const runtime = await resolveRuntime(sessionId);
  const answerer = answeredBy(facts);
  // One at a time, in order, as the runtime was asked before.
  const results: { toolCallId: string; ok: boolean }[] = [];
  for (const id of toolCallIds) {
    const response = { kind: 'tool', approved, ...answerer } as const;
    results.push({ toolCallId: id, ok: await answerChatTurn(sessionId, id, response, runtime) });
  }
  return c.json({ results });
}

/**
 * `answer`: answers for AskUserQuestion. A question is answered by a person
 * too: the three kinds of prompt share one bar, because they are one object to
 * whoever is being asked.
 */
async function answerQuestion(
  c: Context<ApiEnv>,
  { sessionId, facts }: Answering,
  { toolCallId, answers }: AnswerOf<'answer'>,
  resolveRuntime: ResolveRuntime
): Promise<Response> {
  const runtime = await resolveRuntime(sessionId);
  const typed = refuseTypedAnswers(facts, runtime, sessionId, toolCallId, answers);
  if (typed) return problem(c, 'not_from_network', { detail: typed.error });
  const ok = await answerChatTurn(
    sessionId,
    toolCallId,
    { kind: 'question', answers, ...answeredBy(facts) },
    runtime
  );
  if (!ok) {
    if (runtime.hasSession(sessionId)) return sendProblem(c, ALREADY_RESOLVED());
    return sendProblem(c, NOTHING_PENDING('question'));
  }
  return c.json({ ok: true });
}

/** `elicitation`: the response to an MCP server's form. */
async function answerElicitation(
  c: Context<ApiEnv>,
  { sessionId, facts }: Answering,
  { interactionId, action, content }: AnswerOf<'elicitation'>,
  resolveRuntime: ResolveRuntime
): Promise<Response> {
  const runtime = await resolveRuntime(sessionId);
  const typed = refuseTypedElicitation(facts, runtime, sessionId, interactionId, action, content);
  if (typed) return problem(c, 'not_from_network', { detail: typed.error });
  const ok = await answerChatTurn(
    sessionId,
    interactionId,
    { kind: 'elicitation', action, content, ...answeredBy(facts) },
    runtime
  );
  if (!ok) {
    if (runtime.hasSession(sessionId)) return sendProblem(c, ALREADY_RESOLVED());
    return sendProblem(c, NOTHING_PENDING('elicitation'));
  }
  return c.json({ ok: true });
}

/**
 * The answers door, behind {@link requirePersonToAnswer}, and behind the
 * session read guard `routes/sessions.ts` puts in front of every path under
 * `/:id` before it mounts it: the Ask is reachable from every route in the
 * app, so who may answer it is a property of the endpoint rather than of where
 * the card happened to be drawn.
 *
 * The bar and the session id come first, then the body, then each kind's own
 * checks: the order each kind's own route refused in before they were one door.
 *
 * @returns The routes, for `routes/sessions.ts` to mount at its root.
 */
export function createSessionAnswerRoutes(
  deps: { resolveRuntime: ResolveRuntime } = {
    resolveRuntime: (sessionId) => runtimeRegistry.resolveForSession(sessionId),
  }
): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>();

  // POST /api/sessions/:id/answers - Answer what the turn waits on, by kind.
  router.post('/:id/answers', async (c) => {
    const answering = startAnswer(c);
    if (answering instanceof Response) return answering;
    const parsed = SessionAnswerRequestSchema.safeParse(readJsonBody(c));
    if (!parsed.success) return validationProblem(c, parsed.error);
    const answer = parsed.data;
    switch (answer.kind) {
      case 'approve':
        return approveOne(c, answering, answer, deps.resolveRuntime);
      case 'deny':
        return denyOne(c, answering, answer, deps.resolveRuntime);
      case 'approve-batch':
      case 'deny-batch':
        return answerBatch(c, answering, answer, deps.resolveRuntime);
      case 'answer':
        return answerQuestion(c, answering, answer, deps.resolveRuntime);
      case 'elicitation':
        return answerElicitation(c, answering, answer, deps.resolveRuntime);
    }
  });

  return router;
}
