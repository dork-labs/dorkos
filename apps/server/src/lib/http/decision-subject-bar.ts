/**
 * The `decision-authority` bar for a surface that names what it guards
 * (`http.decisionSubject`): the person check of the hand route that subject came from, in that
 * route's order, codes and sentences. A surface that names none runs `assessDecisionAuthority`.
 *
 * The subjects do not share one order on purpose. Each group below is its hand routes' own, built
 * from the same two bars: `resolveDecisionAuthority` (never an agent or an approval token; with
 * login on, somebody signed in) and `requireOperatorCookieUnderLogin` (with login on, a browser
 * session, never an API key). Together those two admit exactly the callers `trustedCaller` does,
 * which the marketplace and Claude account routes ask.
 *
 * It decides only on the real inbound request it is handed, and its pass is the
 * `decision-authority` bar's, so below the mount a capability behind it is refused.
 *
 * @module lib/http/decision-subject-bar
 */
import type { DecisionSubject, DecisionSubjectSentence } from '@dorkos/shared/capabilities';
import type { Problem, ProblemCode } from '@dorkos/shared/problem';
import { problemBody } from '@dorkos/http-kit';
import type { RequestFacts } from '../../http/request-facts.js';
import { readCallerAuthority, requireOperatorCookieUnderLogin } from '../caller-authority.js';
import {
  resolveDecisionAuthority,
  type DecisionAuthorityResult,
} from '../../services/core/approvals/index.js';
import type { DecisionRefusalCode } from '../../services/core/approvals/decision-authority.js';
import type { DecisionAuthorityOutcome } from './decision-authority-bar.js';

type Allowed = Extract<DecisionAuthorityResult, { allowed: true }>;

const authorityOf = (facts: RequestFacts): DecisionAuthorityResult =>
  resolveDecisionAuthority(readCallerAuthority(facts));
const pass = (authority: Allowed): DecisionAuthorityOutcome => ({
  ok: true,
  posture: authority.posture,
});
const refuse = (code: ProblemCode, detail: string): { ok: false; problem: Problem } => ({
  ok: false,
  problem: problemBody(code, { detail }),
});

/** A person's read: both bars, one sentence, and `401 unauthenticated` for nobody signed in. */
function reading(detail: DecisionSubjectSentence) {
  return (facts: RequestFacts): DecisionAuthorityOutcome => {
    const authority = authorityOf(facts);
    if (!authority.allowed) {
      return refuse(authority.code === 'AUTH_REQUIRED' ? 'unauthenticated' : 'person_only', detail);
    }
    if (requireOperatorCookieUnderLogin(facts, 'agent instructions')) {
      return refuse('person_only', detail);
    }
    return pass(authority);
  };
}

/** The agent files' writes: `resolveDecisionAuthority` alone, so an API key under login passes. */
function agentFiles(detail: DecisionSubjectSentence) {
  return (facts: RequestFacts): DecisionAuthorityOutcome => {
    const authority = authorityOf(facts);
    return authority.allowed ? pass(authority) : refuse('person_only', detail);
  };
}

/** The marketplace's: `operator_only` for an agent or nobody, then `person_only` for a key. */
function marketplace(agent: DecisionSubjectSentence, signIn: DecisionSubjectSentence) {
  return (facts: RequestFacts): DecisionAuthorityOutcome => {
    const authority = authorityOf(facts);
    if (!authority.allowed) return refuse('operator_only', agent);
    if (requireOperatorCookieUnderLogin(facts, 'this')) return refuse('person_only', signIn);
    return pass(authority);
  };
}

/** A Claude account's: the browser session first, in the cookie bar's own words, then the agent. */
function claudeAccount(subject: DecisionSubject, agent: DecisionSubjectSentence) {
  return (facts: RequestFacts): DecisionAuthorityOutcome => {
    const cookieRefusal = requireOperatorCookieUnderLogin(facts, subject);
    if (cookieRefusal) return refuse('person_only', cookieRefusal.error);
    const authority = authorityOf(facts);
    return authority.allowed ? pass(authority) : refuse('person_only', agent);
  };
}

/** Why a caller may not answer an approval, as `resolveDecisionAuthority` says it. */
const APPROVAL_SENTENCES: Readonly<Record<DecisionRefusalCode, DecisionSubjectSentence>> = {
  AGENT_CANNOT_DECIDE: 'Approvals are decided by a person in DorkOS, not by an agent',
  REQUESTER_CANNOT_DECIDE: 'The caller holding an approval token cannot also decide that approval',
  AUTH_REQUIRED: 'Sign in to DorkOS to decide an approval',
};

/**
 * A person's answer: the approval answer's two bars, the first in its own words. An API key hears
 * the route's own sentence, or the cookie bar's where the route has none.
 */
function answering(subject: DecisionSubject, key?: DecisionSubjectSentence) {
  return (facts: RequestFacts): DecisionAuthorityOutcome => {
    const authority = authorityOf(facts);
    if (!authority.allowed) {
      const code = authority.code === 'AUTH_REQUIRED' ? 'unauthenticated' : 'person_only';
      return refuse(code, APPROVAL_SENTENCES[authority.code]);
    }
    const cookieRefusal = requireOperatorCookieUnderLogin(facts, subject);
    return cookieRefusal ? refuse('person_only', key ?? cookieRefusal.error) : pass(authority);
  };
}

/** Each subject's one check. */
const CHECKS: Readonly<Record<DecisionSubject, (facts: RequestFacts) => DecisionAuthorityOutcome>> =
  {
    'agent instructions': reading(
      'Only a person can read this view. Agents can read the template.'
    ),
    'syncing agent files': agentFiles('Only a person can sync agent files, in DorkOS.'),
    'moving a skill': agentFiles('Only a person can move a skill, in DorkOS.'),
    'unlinking a dev link': marketplace(
      'Only you can unlink a dev link, not an agent.',
      'DorkOS requires sign-in. Unlink this in the app.'
    ),
    'a held-back package': marketplace(
      'Only you can decide whether a held-back package runs, not an agent.',
      'DorkOS requires sign-in. In the app, open Marketplace, Installed, and press Review.'
    ),
    'keeping changed files': marketplace(
      'Only you can keep these files as yours, not an agent.',
      'DorkOS requires sign-in. In the app, open Marketplace, Installed, then press Keep these as mine.'
    ),
    "an account's usage check": claudeAccount(
      "an account's usage check",
      'Only a person can start an account check here. Agents use the accounts_probe tool.'
    ),
    'which account folders are hidden': claudeAccount(
      'which account folders are hidden',
      'Only a person can hide an account folder.'
    ),
    'which document routes are on': answering('which document routes are on'),
    'declined hooks': answering(
      'declined hooks',
      'Answer this inside DorkOS, signed in. An API key can’t answer for you.'
    ),
    'whether a tool runs': answering(
      'whether a tool runs',
      'A program with an API key can’t answer. Open DorkOS and answer it there.'
    ),
  };

/**
 * Run a subject's check on one request.
 *
 * @param facts - The real inbound request's facts (`http/request-facts.ts`).
 * @param subject - The capability's declared subject.
 * @returns The posture the person's call rests on, or the refusal's problem.
 */
export function assessDecisionSubject(
  facts: RequestFacts,
  subject: DecisionSubject
): DecisionAuthorityOutcome {
  return CHECKS[subject](facts);
}
