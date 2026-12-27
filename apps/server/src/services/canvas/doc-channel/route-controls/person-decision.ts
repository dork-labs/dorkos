/**
 * Proof that a person, not a program, is changing a document's routes.
 *
 * The route-control writes need the same bars an approval decision needs
 * (`routes/approvals.ts`): a caller that names itself an agent or holds an
 * approval token is refused in every posture, and with login on only a session
 * cookie counts. Running those bars in the HTTP layer alone would leave the
 * service trusting whoever called it. So the bars run HERE, or on the capability
 * mount, which runs the same two for this subject and hands over its own pass. The only
 * way to get a {@link DocRoutePersonDecision} is to pass them: the service refuses any
 * value this module did not mint (DOR-2665).
 *
 * @module services/canvas/doc-channel/route-controls/person-decision
 */
import { resolveDecisionAuthority } from '../../../core/approvals/index.js';
import { decisionAuthorityOf } from '../../../core/capabilities/capability-definition.js';
import {
  readCallerAuthority,
  requireOperatorCookieUnderLogin,
} from '../../../../lib/caller-authority.js';
import { DocRouteGrantError, type DocGrantActor } from '../grant-policy.js';

/** The request facts the person bars read. */
export type DocRoutePersonFacts = Parameters<typeof readCallerAuthority>[0] &
  Parameters<typeof requireOperatorCookieUnderLogin>[0];

/** A person who cleared both bars, with what the audit trail records about them. */
export interface DocRoutePersonDecision {
  /** How the decision's authority was established. */
  readonly posture: 'local-trust' | 'signed-in-operator';
  /** The signed-in account, when login is on. */
  readonly decidedByUserId?: string;
  /** The session gate's resolved user, for the Activity line. */
  readonly user?: Pick<NonNullable<DocRoutePersonFacts['user']>, 'userId'>;
}

/** Why a caller is not a person who may change routes. */
export interface DocRoutePersonRefusal {
  status: number;
  code: string;
  error: string;
}

const minted = new WeakSet<object>();

/** Mint the decision a passed bar earned. */
function mint(
  posture: DocRoutePersonDecision['posture'],
  user: DocRoutePersonDecision['user']
): DocRoutePersonDecision {
  const decision: DocRoutePersonDecision = Object.freeze({
    posture,
    ...(posture === 'signed-in-operator' && user ? { decidedByUserId: user.userId } : {}),
    ...(user ? { user } : {}),
  });
  minted.add(decision);
  return decision;
}

/**
 * Run both person bars and, when they clear, mint the decision the service needs.
 *
 * @param facts - The request's facts, with the session gate's resolved user.
 * @param subject - What the person is changing, for the login-on refusal sentence.
 */
export function decideAsPerson(
  facts: DocRoutePersonFacts,
  subject = 'which document routes are on'
): { decision: DocRoutePersonDecision } | { refusal: DocRoutePersonRefusal } {
  const authority = resolveDecisionAuthority(readCallerAuthority(facts));
  if (!authority.allowed)
    return { refusal: { status: authority.status, code: authority.code, error: authority.error } };
  const notAPerson = requireOperatorCookieUnderLogin(facts, subject);
  if (notAPerson) return { refusal: notAPerson };
  return { decision: mint(authority.posture, facts.user) };
}

/**
 * The decision for a call the mount's `decision-authority` bar let through for this subject, from
 * that bar's own pass: the same two bars, run on the request that runs the call, so a held call's
 * is the confirming person's.
 *
 * @public Staged for the document-route writes on the capability mount (DOR-4978).
 * @param personBar - The handler's `context.personBar`.
 * @returns The decision, or `undefined` for anything but that bar's pass for document routes.
 */
export function decisionOfPass(personBar: unknown): DocRoutePersonDecision | undefined {
  const pass = decisionAuthorityOf(personBar);
  if (pass?.subject !== 'which document routes are on') return undefined;
  return mint(pass.posture, pass.userId === undefined ? undefined : { userId: pass.userId });
}

/**
 * Refuse anything but a decision {@link decideAsPerson} minted.
 *
 * @param value - What the caller passed as its decision.
 */
export function requirePersonDecision(value: unknown): asserts value is DocRoutePersonDecision {
  if (typeof value !== 'object' || value === null || !minted.has(value))
    throw new DocRouteGrantError('PERSON_REQUIRED', 403);
}

/**
 * Refuse any caller but the operator principal: an agent, however it
 * authenticated, never reaches the controls.
 *
 * @param actor - The verified caller.
 */
export function requireOperatorActor(actor: DocGrantActor): void {
  if (actor.principal.claims.kind !== 'operator')
    throw new DocRouteGrantError('PERSON_REQUIRED', 403);
}
