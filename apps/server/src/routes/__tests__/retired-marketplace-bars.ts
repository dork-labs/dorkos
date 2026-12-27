/**
 * The person checks five marketplace hand routes ran before they became capabilities (DOR-4978),
 * written out as each route had them, for the caller-bar parity tests to hold the mount against:
 * `trustedCaller` first, then `resolveDecisionAuthority` to tell an agent from a caller to sign in;
 * and, for a package source, the `package-source` bar's own function. Past the bar each answers
 * `400`, as the hand route did for the input those tests send.
 *
 * @module routes/__tests__/retired-marketplace-bars
 */
import { Hono } from 'hono';
import { problem, sendProblem } from '@dorkos/http-kit';

import type { ApiEnv } from '../../http/api-chain.js';
import { honoRequestFacts } from '../../http/request-facts.js';
import { readCallerAuthority } from '../../lib/caller-authority.js';
import { refuseUntrustedSourceWrite } from '../../lib/http/package-source-bar.js';
import { resolveDecisionAuthority } from '../../services/core/approvals/index.js';
import { trustedCaller } from '../../services/core/capabilities/index.js';

/** Each person's own write: its method, path, and what it told an agent and a caller to sign in. */
const PERSON_WRITES = [
  [
    'DELETE',
    '/dev-links/:name',
    'Only you can unlink a dev link, not an agent.',
    'DorkOS requires sign-in. Unlink this in the app.',
  ],
  [
    'POST',
    '/held-back/:name/decision',
    'Only you can decide whether a held-back package runs, not an agent.',
    'DorkOS requires sign-in. In the app, open Marketplace, Installed, and press Review.',
  ],
  [
    'POST',
    '/packages/:name/keep-files',
    'Only you can keep these files as yours, not an agent.',
    'DorkOS requires sign-in. In the app, open Marketplace, Installed, then press Keep these as mine.',
  ],
] as const;

/** The five retired routes' checks, for mounting at `/api/marketplace`. */
export function retiredMarketplaceBars(): Hono<ApiEnv> {
  const app = new Hono<ApiEnv>();
  for (const [method, path, agent, signIn] of PERSON_WRITES) {
    app.on(method, path, (c) => {
      const authority = readCallerAuthority(honoRequestFacts(c));
      if (!trustedCaller(authority)) {
        if (!resolveDecisionAuthority(authority).allowed) {
          return problem(c, 'operator_only', { detail: agent });
        }
        return problem(c, 'person_only', { detail: signIn });
      }
      return problem(c, 'invalid_request', { detail: 'Past the bar.' });
    });
  }
  for (const [method, action] of [
    ['POST', 'add'],
    ['DELETE', 'remove'],
  ] as const) {
    app.on(method, '/sources', (c) => {
      const refusal = refuseUntrustedSourceWrite(honoRequestFacts(c), action);
      if (refusal) return sendProblem(c, refusal);
      return problem(c, 'invalid_request', { detail: 'Past the bar.' });
    });
  }
  return app;
}
