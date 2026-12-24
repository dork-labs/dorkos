/**
 * The guard a sensitive route calls instead of running its action: hold it,
 * and ask the person to confirm it's them (DOR-3234).
 *
 * A guarded route does everything it would before committing, its own person
 * bar and input checks included, then hands its commit to
 * {@link holdForStepUp} rather than calling it. The answer is `428` with the
 * held action's id. The action runs only when the person confirms that id
 * with their password (`routes/step-up.ts`), and the route that confirms it
 * answers with the action's own status and body.
 *
 * Step-up is about who is at the keyboard, never where a message came from: a
 * held action waits on a person's password whatever started the request, and
 * it never lowers or raises any agent's level.
 *
 * @module routes/step-up-guard
 */
import type { Context } from 'hono';

import { problem } from '@dorkos/http-kit';

import { STEP_UP_REQUIRED_CODE, type StepUpRequiredBody } from '@dorkos/shared/step-up';

import type { ApiEnv } from '../http/api-chain.js';
import { honoRequestFacts, type RequestFacts } from '../http/request-facts.js';
import { readOwnerAccount } from '../services/core/auth/index.js';
import { isAtThisComputer } from '../services/core/auth/gate-policy.js';
import {
  holdStepUp,
  HeldStepUpCapacityError,
  type StepUpActionInput,
} from '../services/core/auth/step-up/step-up-holds.js';
import { requestCodeForHash } from '../services/core/request-code/request-code.js';
import { ApprovalInputNotBindableError } from '../services/core/approvals/approval-input-hash.js';

/**
 * Whether the person at this computer goes on with no "Confirm it's you"
 * sheet: only while no owner exists, so there is no password to ask for (the
 * `runOrHold` rule the MCP servers' routes kept).
 *
 * A loaded mini app an agent can edit is NOT a reason to skip the sheet. Its
 * code could script anything the page holds (the cookie, the person proof), so
 * the hold stands and the sheet asks the person to fix those mini apps first.
 *
 * Never true away from this computer: there the hold stands.
 *
 * @param facts - The request's facts.
 */
export function deskGoesOnWithoutSheet(facts: RequestFacts): boolean {
  return isAtThisComputer(facts) && readOwnerAccount() === null;
}

/**
 * Hold a route's action until the person confirms it's them, and answer with
 * the held action's id. Nothing is written here.
 *
 * @param c - The request that asked for the action.
 * @param action - What to hold. See {@link StepUpActionInput}.
 * @returns The `428` answer, or a `403` `person_only` problem when an owner
 *   exists and the caller has no browser session: every such caller would
 *   share one held-action owner, so any of them could confirm another's.
 */
export function holdForStepUp(c: Context<ApiEnv>, action: StepUpActionInput): Response {
  const sessionId = honoRequestFacts(c).user?.sessionId ?? null;
  if (sessionId === null && readOwnerAccount() !== null) {
    return problem(c, 'person_only', { detail: 'Only you can confirm this, in the DorkOS app.' });
  }
  let statement;
  try {
    statement = holdStepUp(action, sessionId);
  } catch (error) {
    if (error instanceof HeldStepUpCapacityError) {
      return problem(c, 'rate_limited', {
        detail: 'Too many actions are waiting. Try again shortly.',
      });
    }
    if (error instanceof ApprovalInputNotBindableError) {
      return problem(c, 'invalid_request', { detail: 'That can’t be confirmed as asked.' });
    }
    throw error;
  }
  const body: StepUpRequiredBody = {
    error: 'Confirm it’s you to do this.',
    code: STEP_UP_REQUIRED_CODE,
    heldActionId: statement.heldActionId,
    expiresAt: statement.expiresAt,
  };
  // The same fingerprint the sheet shows (`routes/step-up.ts`), for a page outside the app.
  body.requestCode = requestCodeForHash(statement.inputSha256);
  c.header('Cache-Control', 'no-store');
  return c.json(body, 428);
}
