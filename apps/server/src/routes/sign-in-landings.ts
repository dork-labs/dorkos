/**
 * The place check in front of `/api/sign-in-landings`. The record and Try again are capabilities
 * the mount serves behind the `place` bar, which runs this same check
 * (`services/core/sign-in-landing/sign-in-landing-capabilities.ts`, DOR-4978). This one answers
 * for the paths under the group that no route serves, an old spelling among them, so a caller
 * elsewhere still hears a refusal there and never learns which paths exist.
 *
 * @module routes/sign-in-landings
 */
import { Hono } from 'hono';
import { problem } from '@dorkos/http-kit';
import type { ApiEnv } from '../http/api-chain.js';
import { honoRequestFacts } from '../http/request-facts.js';
import { isAtThisComputer } from '../services/core/auth/gate-policy.js';

/**
 * Build the check mounted at `/api/sign-in-landings`.
 *
 * @returns The group, which serves nothing itself.
 */
export function createSignInLandingRoutes(): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>();
  router.use('*', async (c, next) => {
    if (!isAtThisComputer(honoRequestFacts(c))) {
      return problem(c, 'operator_only', { detail: 'Open this on the computer DorkOS runs on.' });
    }
    return next();
  });
  return router;
}
