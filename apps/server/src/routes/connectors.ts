/**
 * Every `/api/connectors` group, in the one order they answer in.
 *
 * Five groups share the prefix, and the order is part of what they answer:
 *
 * 1. **Notifications** (`/connections/:id/events/*`): any path under one
 *    connection's notifications asks for the owner before anything else.
 * 2. **Answering an owner review**, whose migration gate has no path:
 *    it stands in front of every group after it as well.
 * 3. **Connections resources** (the catalog, accounts, sign-in flows).
 * 4. **Program execution and usage**, added once the capability registry
 *    exists.
 * 5. **Mini app access**: the one page outside the app where a person
 *    gives a mini app a yes (`routes/mini-app-access-page.ts`). The list and
 *    taking a yes back are capabilities the mount serves
 *    (`services/connectors/owner-access/`, DOR-4978).
 *
 * Provider keys, asking for a review, cancelling a held action and the
 * writes-back switch are capabilities the mount serves too (DOR-4978).
 *
 * No route in one group shares a method and path with a route in another, so
 * a `:param` in one never claims a literal path another group answers. The
 * signed webhook ingress is not here: it answers before the body is parsed
 * and before the session gate (`services/connectors/events/signed-ingress.ts`).
 *
 * @module routes/connectors
 */
import { Hono, type Context } from 'hono';
import { routePath } from 'hono/route';
import type { ApiEnv } from '../http/api-chain.js';
import { errorReply } from '../middleware/error-handler.js';
import { CONNECTION_FAILED, logUnknownFailure } from '../services/connectors/unknown-failure.js';
import { createConnectorEventsRoutes, type ConnectorEventsRouterDeps } from './connector-events.js';
import {
  createConnectorExecutionRoutes,
  type ConnectorExecutionRouterDeps,
} from './connector-execution.js';
import {
  createConnectorManagementRoutes,
  type ConnectorManagementRouterDeps,
} from './connector-management.js';
import {
  createConnectorResourcesRoutes,
  type ConnectorResourcesRouterDeps,
} from './connector-resources.js';
import {
  createMiniAppAccessPageRoutes,
  type MiniAppAccessPageRouterDeps,
} from './mini-app-access-page.js';

/** What the connector groups read, one entry per group. */
export interface ConnectorRoutesDeps {
  /** The owner's notification setup (`/connections/:id/events/*`). */
  events: ConnectorEventsRouterDeps;
  /** Owner reviews, agent requests and grant changes. */
  management: ConnectorManagementRouterDeps;
  /** The catalog, the owner's accounts and their sign-in flows. */
  resources: ConnectorResourcesRouterDeps;
  /** Program execution and usage; set once the capability registry is composed. */
  execution?: ConnectorExecutionRouterDeps;
  /** The page outside the app where a person gives a mini app a yes (`/mini-app-access`). */
  miniAppAccess?: MiniAppAccessPageRouterDeps;
}

/**
 * An error a connector route threw on, on its way to the chain's `onError`. One the chain
 * answers in words of its own passes unchanged; anything else logs only the route's pattern and
 * the error's class, and goes on as a fixed sentence, which the chain answers as the same `500`.
 */
function passOnFailure(error: Error, c: Context<ApiEnv>): never {
  if (errorReply(error).body.code !== 'internal_error') throw error;
  logUnknownFailure({ method: c.req.method, route: routePath(c) }, error);
  throw new Error(CONNECTION_FAILED);
}

/**
 * Build the connector groups, in order, for mounting at `/api/connectors`.
 *
 * @param deps - See {@link ConnectorRoutesDeps}.
 * @returns The routes.
 */
export function createConnectorRoutes(deps: ConnectorRoutesDeps): Hono<ApiEnv> {
  const app = new Hono<ApiEnv>();
  app.onError(passOnFailure);
  app.route('/', createConnectorEventsRoutes(deps.events));
  app.route('/', createConnectorManagementRoutes(deps.management));
  app.route('/', createConnectorResourcesRoutes(deps.resources));
  if (deps.execution) app.route('/', createConnectorExecutionRoutes(deps.execution));
  // The spending writes are `connectors.set_spending_*` on the capability mount (DOR-4978).
  if (deps.miniAppAccess) app.route('/', createMiniAppAccessPageRoutes(deps.miniAppAccess));
  return app;
}
