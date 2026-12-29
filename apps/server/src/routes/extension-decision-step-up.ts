/** Lasting mini app grants, re-reading what they give at confirmation. */
import type { Context } from 'hono';
import type { ApiEnv } from '../http/api-chain.js';
import { honoRequestFacts, type RequestFacts } from '../http/request-facts.js';
import { isAtThisComputer } from '../services/core/auth/gate-policy.js';
import type { Problem } from '@dorkos/shared/problem';
import { problem, problemBody, sendProblem } from '@dorkos/http-kit';
import { assessPerson, type PersonBarCopy } from '../lib/http/person-bar.js';

/** What a caller away from this computer without a signed-in session is told. */
const SIGN_IN_TO_DECIDE = 'Sign in to DorkOS to decide an approval.';
import { deskGoesOnWithoutSheet, holdForStepUp } from './step-up-guard.js';
import { hashApprovalInput } from '../services/core/approvals/approval-input-hash.js';
import {
  grantsPower,
  refuseApprovalYesFromNetwork,
} from '../services/core/approvals/model/approval-answer-policy.js';

/** The problem document for a yes refused because it came over the network. */
function networkRefusal(refusal: { error: string }): Problem {
  return problemBody('not_from_network', { detail: refusal.error });
}

/** Confirm a lasting mini-app grant, re-reading its complete server-owned snapshot. */
export function holdExtensionPowerChange(
  c: Context<ApiEnv>,
  action: {
    id: string;
    effect: string;
    copy: PersonBarCopy;
    reason: string;
    read: () => unknown;
    run: (facts: RequestFacts) => Promise<Response> | Response;
  }
): Response | undefined {
  if (!grantsPower({ kind: action.effect })) return undefined;
  const facts = honoRequestFacts(c);
  const network = refuseApprovalYesFromNetwork(facts);
  if (network) return sendProblem(c, networkRefusal(network));
  if (deskGoesOnWithoutSheet(facts)) return undefined;
  if (!isAtThisComputer(facts) && (facts.user?.credential !== 'cookie' || !facts.user.sessionId))
    return problem(c, 'person_only', { detail: SIGN_IN_TO_DECIDE });
  const readHash = () => hashApprovalInput({ effect: action.effect, snapshot: action.read() });
  const input = { effect: action.effect, snapshot: action.read() };
  const hash = hashApprovalInput(input);
  return holdForStepUp(c, {
    kind: 'extension.grant',
    target: action.id,
    input,
    reason: action.reason,
    binding: { hash, currentHash: readHash },
    commit: async (facts) => {
      const refused = assessPerson(facts, action.copy);
      if (refused) return refused;
      const network = refuseApprovalYesFromNetwork(facts);
      if (network) return { status: 403, body: networkRefusal(network) };
      const response = await action.run(facts);
      return {
        status: response.status,
        body: response.status === 204 ? null : await response.json(),
      };
    },
  });
}
