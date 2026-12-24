/**
 * The `decision-authority` caller bar (`http.callerBar: 'decision-authority'`, DOR-4978): the two
 * bars every permission write runs, so "who counts as a person" means the same thing on the
 * capability mount, on the permission hand routes that stay (`routes/permissions.ts`) and on the
 * approval decide route.
 *
 * 1. `resolveDecisionAuthority(readCallerAuthority(facts))` refuses any caller presenting
 *    `X-DorkOS-Agent` (resolved or not) and any caller holding an approval token, and with login
 *    on any caller nobody signed in as (`401 unauthenticated`).
 * 2. `requireOperatorCookieUnderLogin`: with login on, only a browser session counts, never a
 *    per-user API key (DOR-474).
 *
 * Each refusal says {@link DECISION_AUTHORITY_REFUSAL}. A pass names the posture it rests on
 * (`local-trust` with login off, `signed-in-operator` with it on), which the write records as who
 * made it.
 *
 * It decides only on the real inbound request it is handed. The capability mount hands it the
 * request's own facts on the REST path and on `/invoke`; no other door can, so below the mount a
 * capability behind this bar is refused (`context/owner-authority.ts`).
 *
 * @module lib/http/decision-authority-bar
 */
import { DECISION_AUTHORITY_REFUSAL } from '@dorkos/shared/capabilities';
import type { Problem } from '@dorkos/shared/problem';
import { problemBody } from '@dorkos/http-kit';
import type { RequestFacts } from '../../http/request-facts.js';
import { readCallerAuthority, requireOperatorCookieUnderLogin } from '../caller-authority.js';
import {
  resolveDecisionAuthority,
  type LoginEnabledLookup,
} from '../../services/core/approvals/index.js';

/** What a person's write rests on: login off, or a signed-in person. */
type DecisionPosture = 'local-trust' | 'signed-in-operator';

/** What the bar decided for one request. */
export type DecisionAuthorityOutcome =
  | { readonly ok: true; readonly posture: DecisionPosture }
  | { readonly ok: false; readonly problem: Problem };

/**
 * Run the bar on one request.
 *
 * @param facts - The real inbound request's facts (`http/request-facts.ts`).
 * @param isLoginEnabled - In tests, a login-state lookup; the live config otherwise.
 * @returns The posture a person's write rests on, or the refusal's problem.
 */
export function assessDecisionAuthority(
  facts: RequestFacts,
  isLoginEnabled?: LoginEnabledLookup
): DecisionAuthorityOutcome {
  const authority = resolveDecisionAuthority({
    ...readCallerAuthority(facts),
    ...(isLoginEnabled ? { loginEnabled: isLoginEnabled } : {}),
  });
  // An agent, the caller holding the approval token, or nobody signed in.
  if (!authority.allowed) {
    const code = authority.code === 'AUTH_REQUIRED' ? 'unauthenticated' : 'person_only';
    return { ok: false, problem: problemBody(code, { detail: DECISION_AUTHORITY_REFUSAL }) };
  }
  if (requireOperatorCookieUnderLogin(facts, 'permissions', isLoginEnabled)) {
    return {
      ok: false,
      problem: problemBody('person_only', { detail: DECISION_AUTHORITY_REFUSAL }),
    };
  }
  return { ok: true, posture: authority.posture };
}
