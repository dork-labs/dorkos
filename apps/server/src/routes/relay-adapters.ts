/**
 * Relay adapter management routes — CRUD, enable/disable, events, chats and
 * bindings for external channel adapters.
 *
 * Extracted from {@link module:routes/relay} to keep route files under 500 lines.
 *
 * ## Who the Activity feed says changed a connection or a route
 *
 * Every Activity write here reads the caller (`readActivityActor`) rather than
 * asserting the person did it. Until DOR-1829 all six hardcoded `user` / `'You'`,
 * so an agent adding a Telegram connection or re-pointing somebody's chat route
 * showed up in the operator's own feed as their own action.
 *
 * No person bar was added, deliberately. `relay_enable_adapter` and
 * `relay_disable_adapter` are tier `act` as capabilities — the repo has already
 * decided an agent may do this work — and unlike the extensions toggles
 * (DOR-1507) none of it writes a leaf of the `operator-only` `extensions`
 * section of `~/.dork/config.json`; adapters live in Relay's own store.
 *
 * The chat route writes left for the capability mount (A1 ruling R6): adding,
 * changing and widening a route are `relay.create_binding`,
 * `relay.update_binding` and `relay.widen_binding`, and one rule decides what
 * widens (`lib/relay/chat-route-widening.ts`).
 *
 * @module routes/relay-adapters
 */
import { Hono } from 'hono';
import { honoRateLimit } from '../http/rate-limiter.js';
import type { ApiEnv } from '../http/api-chain.js';
import { problem } from '@dorkos/http-kit';
import { logger } from '../lib/logger.js';
import type { AdapterManager } from '../services/relay/adapter-manager.js';
import { registerConfirmReferencesRoute } from './relay-adapter-http.js';
import { BINDING_NOT_FOUND, BINDINGS_STARTING } from './relay-problems.js';
import { registerSettingRoutes } from './relay-adapter-setting-routes.js';
import type { ActivityService } from '../services/record/activity/activity-service.js';

/** What the connection routes read. */
export interface AdapterRouteDeps {
  /** Adapter lifecycle manager for external channel adapters. */
  adapterManager: AdapterManager;
  /** Where connection and chat-route changes are recorded. */
  activity?: ActivityService;
}

/**
 * The connection routes that stay by hand: test, add and save a connection,
 * confirm its settings, turn it back on, and test a chat route. Mounted under the Relay routes when an
 * {@link AdapterManager} is available, beside the webhook receiver
 * (`routes/relay-webhooks.ts`).
 *
 * @param deps - See {@link AdapterRouteDeps}.
 * @returns The routes.
 */
export function createAdapterRoutes(deps: AdapterRouteDeps): Hono<ApiEnv> {
  const { adapterManager, activity } = deps;
  const router = new Hono<ApiEnv>();

  // The lists and the `/:id` reads are capabilities the mount serves
  // (`services/relay/setup-reads/`, DOR-4978), and so are re-reading the saved
  // connections, turning one off, and a connection's events and seen chats
  // (`services/relay/bus-doors/relay-connection-doors.ts`).

  // Test, add and save: held for "Confirm it's you" when they hand a
  // connection a person's setting (DOR-3234).
  registerSettingRoutes(router, { adapterManager, activity });

  // DELETE /adapters/:id is `relay.remove_connection` on the capability mount: the
  // person's door, behind "Confirm it's you" (`services/relay/setup-reads/`, DOR-4978).

  // Confirming a connection's settings stays here; taking the confirm back and turning a
  // connection back on are `relay.withdraw_setting_confirmation` and `relay.turn_on_connection` on
  // the capability mount (`services/relay/setup-reads/relay-connection-switches.ts`, DOR-4978).
  registerConfirmReferencesRoute(router, adapterManager);

  // POST /bindings, PATCH /bindings/:id and POST /bindings/widenings are the chat route
  // capabilities on the mount: `relay.create_binding`, `relay.update_binding` and
  // `relay.widen_binding` (`services/relay/chat-routes/`, A1 ruling R6, DOR-4978).

  // DELETE /bindings/:id is the `relay.delete_binding` capability's HTTP door: one act with
  // the `binding_delete` tool, under the same gate (`services/relay/agent-tools/`, DOR-4978).

  // Rate limiter for binding test endpoint — 10 tests per minute per caller.
  // Keys through the shared `rateLimitKey`, like every other limiter here: the
  // TCP peer address, not the spoofable `X-Forwarded-For` that `req.ip` derives
  // from `trust proxy` (DOR-1711).
  const testRateLimiter = honoRateLimit({
    windowMs: 60_000,
    limit: 10,
    headers: 'standard',
    // Never sent: `onLimited` answers every refusal as a problem.
    message: {},
    onLimited: (c) =>
      problem(c, 'rate_limited', { detail: 'Too many tests. Wait a minute, then try again.' }),
  });

  // POST /bindings/:id/tests — Synthetic routing test probe
  router.post('/bindings/:id/tests', testRateLimiter, async (c) => {
    const bindingStore = adapterManager.getBindingStore();
    if (!bindingStore) {
      return problem(c, 'temporarily_unavailable', { detail: BINDINGS_STARTING });
    }

    const binding = bindingStore.getById(c.req.param('id'));
    if (!binding) {
      return problem(c, 'not_found', { detail: BINDING_NOT_FOUND });
    }

    if (binding.enabled === false) {
      return problem(c, 'chat_route_paused', {
        detail: 'This chat route is paused. Resume it to run a test.',
      });
    }

    const bindingRouter = adapterManager.getBindingRouter();
    if (!bindingRouter) {
      return problem(c, 'temporarily_unavailable', { detail: BINDINGS_STARTING });
    }

    try {
      const result = bindingRouter.testBinding(binding.id);

      return c.json({
        ok: result.ok,
        resolved: result.resolved,
        latencyMs: result.latencyMs,
        wouldDeliverTo: result.wouldDeliverTo,
        reason: result.reason,
        details: result.details,
      });
    } catch (err) {
      logger.error('[relay] testing a chat route failed', { err });
      return problem(c, 'internal_error', { detail: 'Couldn’t test that chat route. Try again.' });
    }
  });

  return router;
}
