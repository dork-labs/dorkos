/**
 * Which program a request to the connected apps comes from: the checks behind the connector doors
 * only an API key may use, and the `connector-program` and `connector-requester` caller bars
 * (`http.callerBar`).
 *
 * The hand routes (`routes/connector-execution.ts`, `routes/connector-management.ts`) and the
 * capability mount (`routes/capability-connector-program-bar.ts`) run the same functions here, so
 * every caller gets the same status, code and sentence, in the same order.
 *
 * - {@link resolveProgramPrincipal}: an agent's header first (`403 forbidden`), then a verified
 *   API key (`401 unauthenticated`), then the owner it belongs to and the key still being live
 *   (`401 unauthenticated`).
 * - {@link resolveReviewRequester}: a page on an origin this server does not serve (`403
 *   origin_not_allowed`), then an agent or an approval token (`403 person_only`), then a verified
 *   key and the owner it belongs to (`401 unauthenticated`), or, with no key, the account-decision
 *   bar. {@link resolveReviewProgram} is that check for a door only a program may use.
 *
 * @module lib/http/connector-program-bar
 */
import { ACCOUNT_DECISION_OWNER_ONLY } from '@dorkos/shared/capabilities';
import { problemBody } from '@dorkos/http-kit';
import type { Problem, ProblemCode } from '@dorkos/shared/problem';
import type { RequestUser } from '../../services/core/auth/session-gate.js';
import type {
  ConnectorOwnerAuthority,
  ServerPrincipalProof,
} from '../../services/core/connections-lease/index.js';
import {
  accountDecisionBar,
  accountDecisionSentence,
  ACCOUNT_DECISION_SENTENCES,
  fromForeignOrigin,
  presentsMachineSignal,
  type AccountDecisionFacts,
  type AccountDecisionPolicy,
} from './account-decision-bar.js';
import { presentsAgentIdentity } from './agent-identity-header.js';

/** The server's policy for the checks, injected at the composition root. */
export interface ConnectorProgramPolicy extends AccountDecisionPolicy {
  /** API-key principal minting, which also checks that the key is still live. */
  readonly programPrincipals: {
    mint(user: RequestUser, owner: ConnectorOwnerAuthority): ServerPrincipalProof | undefined;
  };
}

/** Who asks for an account change: a program by its key, or the operator at the app. */
export interface ReviewRequester<Kind extends 'program' | 'operator' = 'program' | 'operator'> {
  readonly kind: Kind;
  /** The key's id for a program; the owner's id for the operator. */
  readonly requesterId: string;
  readonly owner: ConnectorOwnerAuthority;
}

/** What a check answers: who is calling, or the refusal to answer with. */
export type ConnectorCallerOutcome<T> =
  { readonly ok: true; readonly caller: T } | { readonly ok: false; readonly problem: Problem };

/** What each refusal says, apart from the account-decision bar's own. */
const SENTENCES = {
  notAnAgent: 'Run this with an API key, outside an agent’s chat.',
  accessKey: 'Use a verified API key to call this service.',
  accessUnconfirmed: 'DorkOS couldn’t confirm this API key’s access. Use another key.',
  reviewMachine: 'Agents and approval tokens can’t make account decisions.',
  reviewKey: 'Use a verified API key to ask for an account change.',
} as const;

function refuse(code: ProblemCode, detail: string): { readonly ok: false; problem: Problem } {
  return { ok: false, problem: problemBody(code, { detail }) };
}

/**
 * The program principal an API key proves, minted for this one request. Refuses any agent session
 * outright, verified or not: an agent runs actions through its own tools, never through this door.
 *
 * @param facts - The real inbound request's facts, carrying the session gate's verified user.
 * @param policy - The deployment owner and the key's principal mint.
 * @returns The principal, or the refusal.
 */
export function resolveProgramPrincipal(
  facts: AccountDecisionFacts,
  policy: Pick<ConnectorProgramPolicy, 'resolveOwner' | 'programPrincipals'>
): ConnectorCallerOutcome<ServerPrincipalProof> {
  if (presentsAgentIdentity(facts)) return refuse('forbidden', SENTENCES.notAnAgent);
  // The session gate verified the key in every posture (DOR-5313): a request
  // that carries one and reaches here is the program it names.
  const { user } = facts;
  if (user?.credential !== 'api-key' || !user.credentialId) {
    return refuse('unauthenticated', SENTENCES.accessKey);
  }
  const owner = policy.resolveOwner(user);
  const principal = owner ? policy.programPrincipals.mint(user, owner) : undefined;
  if (!principal) return refuse('unauthenticated', SENTENCES.accessUnconfirmed);
  return { ok: true, caller: principal };
}

/**
 * Who is asking for a review: a program proving an API key, or the operator at the app. Agents and
 * approval-token holders are neither.
 *
 * @param facts - The real inbound request's facts, carrying the session gate's verified user.
 * @param policy - The deployment owner and the login and origin policy.
 * @returns The requester, or the refusal.
 */
export function resolveReviewRequester(
  facts: AccountDecisionFacts,
  policy: AccountDecisionPolicy
): ConnectorCallerOutcome<ReviewRequester> {
  if (fromForeignOrigin(facts, policy)) {
    return refuse('origin_not_allowed', ACCOUNT_DECISION_SENTENCES['foreign-origin']);
  }
  if (presentsMachineSignal(facts)) return refuse('person_only', SENTENCES.reviewMachine);
  // The session gate verified any key in every posture (DOR-5313): a request
  // that carries one and reaches here is the program it names.
  const { user } = facts;
  if (user?.credential === 'api-key') {
    if (!user.credentialId) return refuse('unauthenticated', SENTENCES.reviewKey);
    const owner = policy.resolveOwner(user);
    if (!owner) return refuse('unauthenticated', ACCOUNT_DECISION_SENTENCES['owner-unknown']);
    return { ok: true, caller: { kind: 'program', requesterId: user.credentialId, owner } };
  }
  const outcome = accountDecisionBar(facts, policy);
  if (!outcome.ok) {
    const { code, which } = outcome.refusal;
    return refuse(code, accountDecisionSentence(which, ACCOUNT_DECISION_OWNER_ONLY[0]));
  }
  const { owner } = outcome;
  const requesterId = owner.kind === 'user' ? owner.userId : owner.installationId;
  return { ok: true, caller: { kind: 'operator', requesterId, owner } };
}

/**
 * {@link resolveReviewRequester} for a door only a program may use: the operator at the app is
 * told to use a key.
 *
 * @param facts - The real inbound request's facts.
 * @param policy - The deployment owner and the login and origin policy.
 * @returns The program, or the refusal.
 */
export function resolveReviewProgram(
  facts: AccountDecisionFacts,
  policy: AccountDecisionPolicy
): ConnectorCallerOutcome<ReviewRequester<'program'>> {
  const outcome = resolveReviewRequester(facts, policy);
  if (!outcome.ok) return outcome;
  const { kind, requesterId, owner } = outcome.caller;
  if (kind !== 'program') return refuse('unauthenticated', SENTENCES.reviewKey);
  return { ok: true, caller: { kind, requesterId, owner } };
}
