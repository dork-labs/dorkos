/**
 * Compare a capability's declared caller facts with the hand routes' own functions, caller by
 * caller: one app serves a made-up capability on both doors beside a hand route that calls the
 * functions itself, over a real install.
 *
 * @module routes/__tests__/caller-facts-harness
 */
import { Hono } from 'hono';
import { noopLogger } from '@dorkos/shared/logger';
import type { HttpCallerFact } from '@dorkos/shared/capabilities';
import type { ApiEnv } from '../../http/api-chain.js';
import { honoRequestFacts, type RequestFacts } from '../../http/request-facts.js';
import {
  composeRegistry,
  type CapabilityDefinition,
} from '../../services/core/capabilities/index.js';
import type { HttpCallerFacts } from '../../services/core/capabilities/context/caller-facts.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { probe } from './mount-piece-harness.js';
import { CALLER_KINDS, roomAuthorInstall, type CallerKind } from './room-author-harness.js';

/** One caller kind and the headers it adds. */
export interface CallerRow {
  kind: CallerKind;
  headers: Record<string, string>;
}

/** Every caller kind, each with no window, a window, and only the app's own header. */
export const CALLER_ROWS = CALLER_KINDS.flatMap((kind) => {
  const row = (headers: Record<string, string>): CallerRow => ({ kind, headers });
  return [row({}), row({ 'X-Client-Id': 'window-1' }), row({ 'X-DorkOS-App': '1' })];
});

/**
 * Serve the comparison.
 *
 * @param callerFacts - The facts the made-up capability declares.
 * @param told - What its handler answers from the facts it got.
 * @param byHand - The same answer, from the hand functions.
 * @param method - The capability's method. A write is never served to the network here, since it
 *   declares no network mode.
 * @returns Both doors' and the hand route's answer for one caller; `undefined` facts throw.
 */
export function callerFactsHarness(
  callerFacts: readonly HttpCallerFact[],
  told: (facts: HttpCallerFacts) => unknown,
  byHand: (facts: RequestFacts) => unknown,
  method: 'get' | 'post' = 'get'
) {
  const capability: CapabilityDefinition = {
    ...probe(
      'probe.facts',
      { method, path: '/api/probe-facts', callerFacts },
      async (_input, context) => ({ told: await told(context.request!.callerFacts!) })
    ),
    // It changes nothing whatever its method, so a key's level never decides what is compared.
    tier: 'observe',
  };
  const hand = new Hono<ApiEnv>();
  hand.on(['GET', 'POST'], '/', async (c) => c.json({ told: await byHand(honoRequestFacts(c)) }));
  const install = roomAuthorInstall(() => {
    const capabilities = [capability];
    const registry = composeRegistry([{ name: 'probe', capabilities }], { logger: noopLogger });
    return [
      { path: '/', routes: createCapabilityHttpRoutes({ registry: () => registry, capabilities }) },
      { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry) },
      { path: '/api/hand', routes: hand },
    ];
  });
  const answers = async ({ kind, headers }: CallerRow) => {
    const byRoute = await install.as(kind, method, '/api/hand').set(headers);
    const rest = await install.as(kind, method, '/api/probe-facts').set(headers);
    const invoke = await install
      .as(kind, 'post', '/api/capabilities/probe.facts/invoke')
      .set(headers)
      .send({});
    return [byRoute, rest, invoke].map(({ status, body }) => ({ status, told: body.told }));
  };
  return { install, answers };
}
