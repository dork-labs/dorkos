/**
 * A person's answers to what waits on them, as capabilities the mount serves (spec `agent-trust`
 * §3.3, DOR-5542):
 *
 * - `approvals.answer_approval`: `POST /api/approvals/{id}/decision`, say yes (once or always) or no;
 * - `approvals.dismiss_suggestion`: `POST /api/approvals/{id}/dismiss-suggestion`, "Not now" on the
 *   card's Always allow suggestion;
 * - `approvals.ask_again`: `POST /api/approvals/{id}/ask-again`, a fresh review of one declined hook
 *   request.
 *
 * ## Deciding needs proof of a person, not the absence of proof of a machine
 *
 * `http.decisionSubject: 'an approval'` runs the two bars every approval answer clears, before the
 * input is read, on the REST path and on `/invoke` alike (`lib/http/decision-subject-bar.ts`): never
 * an agent or the caller holding the approval's token, and with login on a browser session, never
 * an API key. `../decision-authority.ts` is the honest statement of what that proves under each
 * posture, including what it cannot prove with login off. **A no is guarded for the same reason as a
 * yes**: an agent that can deny can bury the card that would have told the person. Below the mount a
 * call has no pass and is refused. No MCP tool.
 *
 * Answers go by approval id, never by token, and no answer here returns token material.
 *
 * ## The order of one answer
 *
 * The bar; then, for anything but a no, where it comes from (the network may only deny, DOR-3648);
 * then the body; then a paid run's own bars; then "Confirm it's you". The hold's `when` runs that
 * order on the ask and again on the confirm, before the confirmation is spent. A no is never held.
 *
 * The work itself is the routes' (`routes/approval-answers.ts`), handed over at boot.
 *
 * @module services/core/approvals/doors/approval-answer-capabilities
 */
import { z } from 'zod';
import {
  ApprovalDecisionBodySchema,
  ApprovalDecisionResponseSchema,
  type ApprovalAnswer,
  type ApprovalDecisionResponse,
} from '@dorkos/shared/approval-schemas';
import {
  PERSON_ONLY_CODE,
  PERSON_ONLY_MESSAGE,
  type HttpSurface,
} from '@dorkos/shared/capabilities';
import { PROBLEM_CODES, type Problem, type ProblemCode } from '@dorkos/shared/problem';

import { CapabilityToolError, defineCapability } from '../../capabilities/capability-definition.js';
import {
  decisionAuthorityOf,
  type DecisionAuthorityPass,
} from '../../capabilities/context/decision-authority-pass.js';
import type { RebuiltRefusal } from '../../capabilities/declarations/refusal-sentences.js';
import type { HoldCall, StepUpStatement } from '../../capabilities/declarations/step-up-hold.js';
import type { CapabilityHandlerContext } from '../../capabilities/registry.js';

/** Where one answer comes from: the mount's own answers about the request, never the input. */
export interface AnswerPlace {
  /** The request came over the network. */
  readonly fromNetwork: boolean;
  /** A message of theirs would be held to the runtime's default (`networkTurnHeld`). */
  readonly turnHeld: boolean;
  /** The request comes from this computer. */
  readonly atThisComputer: boolean;
  /** No owner exists yet, so there is no password to ask for. */
  readonly goesOnWithoutSheet: boolean;
  /** A browser session signed in, so a sheet has someone to ask. */
  readonly signedInSession: boolean;
  /** This caller may say yes to a paid run. */
  readonly mayAllowPaidRun: boolean;
  /** The name of the other device they answer from, if any. */
  readonly answeringFrom: () => Promise<string | undefined>;
}

/** A person whose answer is being recorded. */
export interface AnsweringPerson extends AnswerPlace {
  /** The bar's own proof: the posture, and the signed-in account if any. */
  readonly pass: DecisionAuthorityPass;
  /** They confirmed this answer with their password. */
  readonly confirmed: boolean;
}

/** An answer's refusal, as the problem document to send. */
export interface AnswerRefused {
  readonly refused: Problem;
}

/** What answering an approval does, handed over by the routes. */
export interface ApprovalAnswerWork {
  /** Why a yes may not be given from the network, or `undefined` to go on. */
  refuseYesFrom(place: AnswerPlace): Problem | undefined;
  /**
   * A paid run's bars on a yes. A limit that no longer fits **denies the card**, so ask this once
   * per request, never from a second place.
   */
  refusePaidRun(id: string, answer: ApprovalAnswer, place: AnswerPlace): Problem | undefined;
  /** Whether a yes waits for "Confirm it's you". */
  holds(id: string, answer: ApprovalAnswer, place: AnswerPlace): boolean;
  /** What the sheet shows and binds for a held yes, or why nothing can be held. */
  statement(
    id: string,
    answer: ApprovalAnswer,
    place: AnswerPlace
  ): StepUpStatement | AnswerRefused;
  /**
   * Record a yes.
   *
   * @param heldState - On a confirmed yes, the card it was bound to, sealed.
   */
  grant(
    id: string,
    answer: ApprovalAnswer,
    person: AnsweringPerson,
    heldState: string | undefined
  ): Promise<ApprovalDecisionResponse | AnswerRefused>;
  /** Record a no. */
  deny(
    id: string,
    reason: string | undefined,
    person: AnsweringPerson
  ): Promise<ApprovalDecisionResponse | AnswerRefused>;
  /** Stop suggesting Always allow for this card's agent and action. */
  dismissSuggestion(id: string, person: AnsweringPerson): Promise<Acknowledged | AnswerRefused>;
  /** Ask again about one declined hook request. */
  askAgain(id: string): Acknowledged | AnswerRefused;
}

/** The answer of a write that records nothing more to say. */
const AcknowledgedSchema = z.object({ ok: z.literal(true), approvalId: z.string() });
type Acknowledged = z.infer<typeof AcknowledgedSchema>;

let work: ApprovalAnswerWork | undefined;

/**
 * Hand over what answering an approval does.
 *
 * @param next - The work; `undefined` leaves every answer refusing.
 */
export function setApprovalAnswerWork(next: ApprovalAnswerWork | undefined): void {
  work = next;
}

function answerWork(): ApprovalAnswerWork {
  if (!work) throw new Error('An approval was answered before approvals were ready.');
  return work;
}

/** The refusal's tool code; its problem rides beside it. */
const ANSWER_REFUSED = 'APPROVAL_ANSWER_REFUSED';

/** The refusal's problem, as the mount may send it: nothing this schema does not read. */
const RefusalSchema = z.object({
  problem: z.object({
    status: z.union([
      z.literal(400),
      z.literal(403),
      z.literal(404),
      z.literal(409),
      z.literal(410),
      z.literal(412),
      z.literal(500),
    ]),
    code: z.custom<ProblemCode>(
      (code) => typeof code === 'string' && Object.hasOwn(PROBLEM_CODES, code)
    ),
    detail: z.string().min(1),
  }),
});

const REBUILDS = {
  [ANSWER_REFUSED]: (payload: unknown): RebuiltRefusal | undefined => {
    const read = RefusalSchema.safeParse(payload);
    return read.success ? read.data.problem : undefined;
  },
};

function refusal({ status, code, detail, title }: Problem): CapabilityToolError {
  const says = detail ?? title;
  return new CapabilityToolError({
    code: ANSWER_REFUSED,
    error: says,
    problem: { status, code, detail: says },
  });
}

/** The work's own answer, or its refusal thrown. */
function answered<T extends object>(outcome: T | AnswerRefused): T {
  if ('refused' in outcome) throw refusal(outcome.refused);
  return outcome;
}

/** What the mount says about where a call comes from; a call with no request answers nothing. */
function placeOf(call: Pick<HoldCall, 'request'>): AnswerPlace {
  const request = call.request;
  const facts = request?.callerFacts;
  if (!request || !facts?.answeringFrom) {
    throw new CapabilityToolError({ code: PERSON_ONLY_CODE, error: PERSON_ONLY_MESSAGE });
  }
  // A fact the mount could not say counts against the caller.
  return {
    fromNetwork: request.fromNetwork,
    turnHeld: request.networkTurnHeld,
    atThisComputer: facts.atThisComputer === true,
    goesOnWithoutSheet: facts.goesOnWithoutSheet === true,
    signedInSession: facts.signedInSession === true,
    // Read only for a paid run, as the route asked it.
    get mayAllowPaidRun() {
      return facts.mayAllowPaidRun === true;
    },
    answeringFrom: facts.answeringFrom,
  };
}

/** The person the bar let through. */
function personOf(context: CapabilityHandlerContext): AnsweringPerson {
  const pass = decisionAuthorityOf(context.personBar);
  if (!pass) {
    throw new CapabilityToolError({ code: PERSON_ONLY_CODE, error: PERSON_ONLY_MESSAGE });
  }
  const place = placeOf(context);
  return {
    fromNetwork: place.fromNetwork,
    turnHeld: place.turnHeld,
    atThisComputer: place.atThisComputer,
    goesOnWithoutSheet: place.goesOnWithoutSheet,
    signedInSession: place.signedInSession,
    get mayAllowPaidRun() {
      return place.mayAllowPaidRun;
    },
    answeringFrom: place.answeringFrom,
    pass,
    confirmed: context.personConfirmedIt === true,
  };
}

/** The body, read after where a yes comes from: the network hears that first, whatever it sent. */
function readDecision(input: { decision?: unknown }, place: AnswerPlace) {
  const raw = input.decision ?? {};
  if ((raw as { answer?: unknown }).answer !== 'deny') {
    const network = answerWork().refuseYesFrom(place);
    if (network) throw refusal(network);
  }
  return ApprovalDecisionBodySchema.parse(raw);
}

/** Who may answer: a person, by the approval answer's own two bars. */
const PERSON = {
  audience: 'person',
  callerBar: 'decision-authority',
  decisionSubject: 'an approval',
} as const satisfies Partial<HttpSurface>;

const ApprovalId = z.string().describe('The approval, by its id.');

const WHO_MAY_ANSWER =
  '`person_only`: an agent cannot decide, nor can the caller holding the approval token, and ' +
  'with login on only a person signed in to the DorkOS app can.';

/** `approvals.answer_approval`: a person's yes or no. */
export const answerApprovalCapability = defineCapability({
  id: 'approvals.answer_approval',
  title: 'Allow or refuse the requested action',
  description:
    "One person's answer to a pending approval. `answer: 'once'` or `'always'` grants it so the " +
    'requester can spend its token once, on exactly the capability and input the approval is ' +
    'bound to. A caller presenting an agent identity (`X-DorkOS-Agent`) or an approval token ' +
    '(`X-DorkOS-Approval`) is refused in every posture, and when local login is enabled a ' +
    'signed-in person is required. With login disabled DorkOS cannot tell the app apart from a ' +
    'local script, so every decision is recorded in the Activity feed with the posture it was ' +
    'made under.\n\n' +
    "`answer: 'always'` also sets this action to Allowed for the agent that asked, written " +
    'through the same permission service Settings uses, before the agent is told the answer, so ' +
    'the resumed call and the new setting agree. It is refused (409 `always_not_offered`) when ' +
    'DorkOS does not know which agent asked, the action has no permission area, or the area is ' +
    'one that is never Allowed. The pending card says so in advance as `alwaysOffered`. A ' +
    'refusal comes before anything is granted. Away from this computer, a yes needs fresh ' +
    'confirmation for this request.\n\n' +
    "`answer: 'deny'` refuses it, with an optional `reason` the requester sees. Who may deny is " +
    'exactly as for a yes, and denying does not ask for confirmation. From another device on the ' +
    'network, only a deny with no reason is taken.',
  tier: 'act',
  area: null,
  areaNote: 'a person’s own answer to an agent; agents are refused',
  network: 'handler-rules',
  input: z.object({
    id: ApprovalId,
    // As sent: read through `ApprovalDecisionBodySchema` after where a yes comes from.
    decision: z.unknown().optional(),
  }),
  httpBody: ApprovalDecisionBodySchema,
  output: ApprovalDecisionResponseSchema,
  surfaces: {
    http: {
      method: 'post',
      path: '/api/approvals/{id}/decision',
      bodyField: 'decision',
      ...PERSON,
      stepUp: { kind: 'hold' },
      callerFacts: [
        'answeringFrom',
        'atThisComputer',
        'goesOnWithoutSheet',
        'mayAllowPaidRun',
        'signedInSession',
      ],
    },
  },
  stepUpHold: {
    actions: ['approval.grant', 'approval.grant-always'],
    readsRequest: true,
    when: (input, _deps, call) => {
      const place = placeOf(call);
      const decision = readDecision(input, place);
      if (decision.answer === 'deny') return false;
      // Here and nowhere else: over the limit, this denies the card.
      const spend = answerWork().refusePaidRun(input.id, decision.answer, place);
      if (spend) throw refusal(spend);
      return answerWork().holds(input.id, decision.answer, place);
    },
    statement: (_deps, input, call) => {
      const place = placeOf(call);
      const decision = readDecision(input, place);
      if (decision.answer === 'deny') throw new Error('A no was held for confirmation.');
      return answered(answerWork().statement(input.id, decision.answer, place));
    },
  },
  httpErrors: {
    400: {
      description:
        '`invalid_request`: the body failed its checks (an `answer` other than `once`, `always` or ' +
        '`deny`, or a `reason` on a yes), or the permission service refused the setting ' +
        "`answer: 'always'` would write (an unknown action, or one never Allowed).",
    },
    403: {
      description:
        `${WHO_MAY_ANSWER} \`owner_only\`: a paid run, and the caller is not the owner. ` +
        '`not_from_network`: a yes, or a reason on a no, from your network.',
    },
    404: { description: '`not_found`: no such approval.', rebuilds: REBUILDS },
    409: {
      description:
        "`already_resolved`: already decided. `always_not_offered`: `answer: 'always'` on an " +
        'approval that does not offer it, or a paid run. `spend_limit_reached`: the monthly limit ' +
        'stopped a paid run. `conflict`: a card that can only be declined. Nothing is granted.',
    },
    410: { description: '`expired`: it expired before it was decided.' },
    412: {
      description:
        '`precondition_failed`: the request changed while it was confirmed, or an agent’s raise no ' +
        'longer counts because the agent read outside words since it asked.',
    },
    500: {
      description:
        "`internal_error`: Always allow couldn't be saved, so nothing was allowed; or another " +
        "answer won and the saved Always allow couldn't be taken back.",
    },
  },
  invoke: async (_deps, input, context) => {
    const person = personOf(context);
    const decision = readDecision(input, person);
    return answered(
      decision.answer === 'deny'
        ? await answerWork().deny(input.id, decision.reason, person)
        : await answerWork().grant(input.id, decision.answer, person, context.heldState)
    );
  },
});

/** `approvals.dismiss_suggestion`: "Not now" on a card that suggests Always allow. */
export const dismissSuggestionCapability = defineCapability({
  id: 'approvals.dismiss_suggestion',
  title: 'Stop suggesting Always allow',
  description:
    '"Not now" on a card that suggests Always allow: the suggestion never comes back for this ' +
    'agent and action. Recorded as a `permission.suggestion_dismissed` Activity event. Who may ' +
    'call it is exactly as for a decision.',
  tier: 'act',
  area: null,
  areaNote: 'a person turning off a question to themselves; agents are refused',
  network: 'handler-rules',
  input: z.object({ id: ApprovalId }),
  output: AcknowledgedSchema,
  surfaces: {
    http: {
      method: 'post',
      path: '/api/approvals/{id}/dismiss-suggestion',
      ...PERSON,
      callerFacts: ['answeringFrom'],
    },
  },
  httpErrors: {
    403: { description: WHO_MAY_ANSWER },
    404: { description: '`not_found`: no such approval.', rebuilds: REBUILDS },
    409: { description: '`always_not_offered`: this request never suggests Always allow.' },
  },
  invoke: async (_deps, input, context) =>
    answered(await answerWork().dismissSuggestion(input.id, personOf(context))),
});

/** `approvals.ask_again`: a fresh review of one declined hook request. */
export const askAgainCapability = defineCapability({
  id: 'approvals.ask_again',
  title: 'Request a fresh review of one declined hook request',
  description:
    'Rebuilds the current package request and asks again. The first answer stands until a fresh ' +
    'yes. It never grants permission or returns a token, and there is no bulk action. Who may ' +
    'call it is exactly as for a decision.',
  tier: 'act',
  area: null,
  areaNote: 'a person asking to be asked again; agents are refused',
  network: 'handler-rules',
  input: z.object({ id: ApprovalId }),
  output: AcknowledgedSchema,
  surfaces: {
    http: { method: 'post', path: '/api/approvals/{id}/ask-again', ...PERSON },
  },
  httpErrors: {
    403: { description: WHO_MAY_ANSWER },
    409: {
      description:
        '`already_resolved`: already asked again. `conflict`: the request cannot be rebuilt.',
      rebuilds: REBUILDS,
    },
  },
  invoke: async (_deps, input) => answered(answerWork().askAgain(input.id)),
});
