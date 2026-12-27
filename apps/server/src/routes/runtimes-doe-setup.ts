/**
 * Saving the DorkOS model's API key, mounted at `/api/runtimes/doe` by
 * `routes/runtimes.ts`. The setup read, its settings write and the credits model
 * list are capabilities the mount serves (`runtimes.doe_model_setup`,
 * `runtimes.set_doe_inference`, `runtimes.list_doe_credits_models`, DOR-4978).
 *
 * The route is refused to a caller that is not at this computer. It also needs
 * the install's owner (`refuseUnlessAccountOwner`): an identified agent or an
 * approval-token holder is refused in every posture, and under login only the
 * owner's browser session gets through.
 *
 * @module routes/runtimes-doe-setup
 */
import { Hono, type Context } from 'hono';
import { DoeCredentialRequestSchema } from '@dorkos/shared/runtime-connect-schemas';
import type { ApiEnv } from '../http/api-chain.js';
import { problem, readJsonBody, validationProblem } from '@dorkos/http-kit';
import { honoRequestFacts } from '../http/request-facts.js';
import { refuseFrontDoorChange, refuseUnlessAccountOwner } from '../lib/caller-authority.js';
import { storeDoeCredential } from '../services/runtimes/connect/doe-credentials.js';
import { ConnectError } from '../services/runtimes/connect/connect-error.js';
import { isAtThisComputer } from '../services/core/auth/gate-policy.js';
import { frontDoorProblem } from './front-door-step-up.js';
import { connectErrorProblem } from './runtimes-http.js';

/** The 403 for a caller that is not at this computer, or `undefined` when it is. */
function refuseNonLoopback(c: Context<ApiEnv>): Response | undefined {
  if (isAtThisComputer(honoRequestFacts(c))) return undefined;
  return problem(c, 'operator_only', { detail: 'Model setup is only available on this computer.' });
}

/** Credential and billing choices require the local owner, not merely a loopback socket. */
export function refuseDoeAccountChange(c: Context<ApiEnv>): Response | undefined {
  const notLocal = refuseNonLoopback(c);
  if (notLocal) return notLocal;
  const refusal = refuseUnlessAccountOwner(honoRequestFacts(c));
  if (refusal) {
    return problem(c, refusal === 'not-the-owner' ? 'owner_only' : 'person_only', {
      detail: 'Only the owner can change model settings.',
    });
  }
  // Then the front-door bar (DOR-2969), which the owner bar leaves open in one
  // posture: with the gate open, a bearer the gate never read is a program.
  const frontDoor = refuseFrontDoorChange(honoRequestFacts(c), 'model settings');
  return frontDoor ? frontDoorProblem(c, frontDoor) : undefined;
}

/**
 * Create the DorkOS model key route.
 *
 * @returns The route, to mount at `/api/runtimes/doe`.
 */
export function createDoeSetupRoutes(): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>();

  router.post('/credential', async (c) => {
    const refused = refuseDoeAccountChange(c);
    if (refused) return refused;
    const parsed = DoeCredentialRequestSchema.safeParse(readJsonBody(c));
    if (!parsed.success) {
      return validationProblem(c, parsed.error, {
        detail: 'Enter an API key and model settings.',
      });
    }
    try {
      const { inference, secret, profileId } = parsed.data;
      if (profileId === undefined) await storeDoeCredential(inference, secret);
      else await storeDoeCredential(inference, secret, { profileId });
      return c.json({ ok: true, hasKey: true });
    } catch (error) {
      if (error instanceof ConnectError) return connectErrorProblem(c, error);
      return problem(c, 'internal_error', { detail: 'Could not save the API key.' });
    }
  });

  return router;
}
