/**
 * The A2A gateway's endpoints on the Hono chain (DOR-2809,
 * `plans/2026-10-express-to-hono.md` item 18).
 *
 * The gateway itself is framework-free (`@dorkos/a2a-gateway`): fetch-style
 * handlers over the A2A SDK's JSON-RPC transport. This file mounts them, behind
 * the chain every moved route runs (`http/api-chain.ts`: body parse, session
 * gate, agent identity, audit actor) and the surface's own gates:
 *
 * - the fleet card, at the spec's well-known path: the discovery limiter,
 *   then the credential check;
 * - everything under `/a2a`: the credential check, then the route's limiter
 *   (the lighter one for the per-agent card, the tighter one for JSON-RPC).
 *
 * The credential check is `decideMcpAuth` for the `'a2a'` surface: card
 * discovery is open with login off, JSON-RPC execution never is.
 * `http/__tests__/contract/a2a-groups.contract.test.ts` pins the answers.
 *
 * @module routes/a2a
 */
import { Hono, type MiddlewareHandler } from 'hono';
import type { MeshCore } from '@dorkos/mesh';
import type { RelayCore } from '@dorkos/relay';
import { createA2aGateway, type A2aGatewayDeps } from '@dorkos/a2a-gateway';
import type { ApiEnv } from '../http/api-chain.js';
import { closeResponseWithSignIn } from '../http/raw-node-stream.js';
import { problem, readJsonBody } from '@dorkos/http-kit';
import { seatScopeOf } from '../lib/program-reach/program-reach.js';
import { honoRequestFacts } from '../http/request-facts.js';
import { buildA2aRateLimiters } from '../middleware/a2a-rate-limit.js';
import { honoMcpAuth } from '../middleware/mcp-auth.js';
import { logger } from '../lib/logger.js';

/** What the A2A routes read from the running server. */
export interface A2aRouteDeps {
  /** MeshCore instance for agent registry access. */
  meshCore: MeshCore;
  /** RelayCore instance for message routing. */
  relay: RelayCore;
  /** Where the gateway keeps its tasks; the route hands it on and never reads it. */
  db: A2aGatewayDeps['db'];
  /** Base URL advertised on agent cards (public URL when configured). */
  baseUrl: string;
  /** DorkOS version string. */
  version: string;
  /** Max JSON-RPC requests per minute per caller (default 60). */
  rpcMaxPerMinute?: number;
  /** Max card requests per minute per caller (default 300). */
  cardMaxPerMinute?: number;
}

/**
 * A key with `own` reach sends with `agent.send`: A2A's task store lists and
 * reads every caller's tasks, so it is never that key's door (spec
 * `send-to-an-agent` §8.7). Agent cards carry no chats and stay open.
 */
const seatBoundRefused: MiddlewareHandler<ApiEnv> = async (c, next) => {
  if (seatScopeOf(honoRequestFacts(c))) {
    return problem(c, 'person_only', { detail: SEAT_BOUND_DETAIL });
  }
  return next();
};

/** What a seat-bound caller is told at A2A. */
const SEAT_BOUND_DETAIL = 'This key reaches only its own chats. Send with agent.send instead.';

/**
 * Create the A2A routes. Mount at the app root: they answer at
 * `/.well-known/agent-card.json` and under `/a2a`.
 *
 * - `GET /.well-known/agent-card.json`: the fleet card
 * - `GET /a2a/agents/:id/card`: one agent's card (404 if not found)
 * - `POST /a2a/agents/:id`: one agent's JSON-RPC endpoint, the `url` on its
 *   card; binds the target agent from the URL
 * - `POST /a2a`: the fleet JSON-RPC endpoint (requires `metadata.agentId`)
 *
 * @param deps - Services required for A2A gateway operation
 * @returns The routes.
 */
export function createA2aRoutes(deps: A2aRouteDeps): Hono<ApiEnv> {
  const gateway = createA2aGateway({
    agentRegistry: deps.meshCore,
    relay: deps.relay,
    db: deps.db,
    config: { baseUrl: deps.baseUrl, version: deps.version },
    // A cancelled or timed-out turn the gateway could not stop is reported
    // nowhere else (DOR-791) — it belongs in the server's own log, not on a
    // bare console.
    logger,
  });
  const { rpc: rpcLimiter, card: cardLimiter } = buildA2aRateLimiters({
    rpcMaxPerMinute: deps.rpcMaxPerMinute,
    cardMaxPerMinute: deps.cardMaxPerMinute,
  });
  const auth = honoMcpAuth('a2a');
  // The body the chain parsed. The gateway never reads the stream again.
  const rpcOptions = (c: Parameters<typeof readJsonBody>[0]) => ({ parsedBody: readJsonBody(c) });

  const routes = new Hono<ApiEnv>();
  // The fleet card at the spec well-known path (AGENT_CARD_PATH in the A2A
  // SDK — standard clients discover the card here). The discovery limiter runs
  // before the credential check, so unauthenticated scraping is throttled too.
  routes.get('/.well-known/agent-card.json', cardLimiter, auth, () => gateway.fleetCard());
  routes.get('/a2a/agents/:id/card', auth, cardLimiter, (c) =>
    gateway.agentCard(c.req.param('id'))
  );
  // A `message/stream` answer ends when the sign-in that asked for it does (DOR-2969).
  routes.post('/a2a/agents/:id', auth, seatBoundRefused, rpcLimiter, (c) => {
    closeResponseWithSignIn(c);
    return gateway.agentJsonRpc(c.req.param('id'), c.req.raw, rpcOptions(c));
  });
  routes.post('/a2a', auth, seatBoundRefused, rpcLimiter, (c) => {
    closeResponseWithSignIn(c);
    return gateway.jsonRpc(c.req.raw, rpcOptions(c));
  });
  return routes;
}
