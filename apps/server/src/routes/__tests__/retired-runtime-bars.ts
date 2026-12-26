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
import { isAtThisComputer } from '../../services/core/auth/gate-policy.js';

/** What each door that asks only where the caller is told a caller elsewhere. */
export const PLACE_DOORS = [
  ['GET', '/opencode/ollama', 'Runtime connect actions are only available on this computer.'],
  ['GET', '/doe/credits-models', 'Model setup is only available on this computer.'],
  ['POST', '/landing/retries', 'Open this on the computer DorkOS runs on.'],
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
  return app;
}
