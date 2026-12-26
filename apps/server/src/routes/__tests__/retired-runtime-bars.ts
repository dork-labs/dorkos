/**
 * The caller checks the runtime and sign-in page hand routes ran before they became capabilities
 * (DOR-4978), written out as each route had them, for the caller-bar parity tests to hold the mount
 * against. Past the bar each answers `400`, as nothing past it is asked about here.
 *
 * @module routes/__tests__/retired-runtime-bars
 */
import { Hono } from 'hono';
import { problem } from '@dorkos/http-kit';

import type { ApiEnv } from '../../http/api-chain.js';
import { honoRequestFacts } from '../../http/request-facts.js';
import {
  readCallerAuthority,
  requireOperatorCookieUnderLogin,
} from '../../lib/caller-authority.js';
import { trustedCaller } from '../../services/core/capabilities/index.js';
import { isAtThisComputer } from '../../services/core/auth/gate-policy.js';

/** What each door that asks only where the caller is told a caller elsewhere. */
export const PLACE_DOORS = [
  ['GET', '/opencode/ollama', 'Runtime connect actions are only available on this computer.'],
  ['GET', '/doe/credits-models', 'Model setup is only available on this computer.'],
  ['POST', '/landing/retries', 'Open this on the computer DorkOS runs on.'],
] as const;

/** Each account write that asked for a person: what the cookie check named, and what an agent was told. */
const PERSON_DOORS = [
  [
    '/claude-code/accounts/:id/usage-checks',
    "an account's usage check",
    'Only a person can start an account check here. Agents use the accounts_probe tool.',
  ],
  [
    '/claude-code/accounts/found/dismiss',
    'which account folders are hidden',
    'Only a person can hide an account folder.',
  ],
] as const;

/** The retired routes' checks, one app for them all. */
export function retiredRuntimeBars(): Hono<ApiEnv> {
  const app = new Hono<ApiEnv>();
  for (const [method, path, elsewhere] of PLACE_DOORS) {
    app.on(method, path, (c) => {
      if (!isAtThisComputer(honoRequestFacts(c))) {
        return problem(c, 'operator_only', { detail: elsewhere });
      }
      return problem(c, 'invalid_request', { detail: 'Past the bar.' });
    });
  }
  for (const [path, what, agents] of PERSON_DOORS) {
    app.post(path, (c) => {
      const caller = honoRequestFacts(c);
      const signedOut = requireOperatorCookieUnderLogin(caller, what);
      if (signedOut) return problem(c, 'person_only', { detail: signedOut.error });
      if (!trustedCaller(readCallerAuthority(caller))) {
        return problem(c, 'person_only', { detail: agents });
      }
      return problem(c, 'invalid_request', { detail: 'Past the bar.' });
    });
  }
  return app;
}
