/**
 * Every `/api/connectors` group, in the one order they answer in.
 *
 * Eight groups share the prefix, and the order is part of what they answer:
 *
 * 1. **Provider keys** (`/providers`), behind their own migration gate.
 * 2. **Notifications** (`/connections/:id/events/*`): any path under one
 *    connection's notifications asks for the owner before anything else, and
 *    these routes answer their own errors.
 * 3. **Owner reviews and grant changes**, whose migration gate has no path:
 *    it stands in front of every group after it as well.
 * 4. **Connections resources** (the catalog, accounts, sign-in flows).
 * 5. **Program execution and usage**, added once the capability registry
 *    exists.
 * 6. **Held actions** (`DELETE /holds/:id`): cancelling an agent's action in
 *    a connected app while it waits out its cancel window.
 * 7. **Mini app access**: the one page outside the app where a person
 *    gives a mini app a yes (`routes/mini-app-access-page.ts`). The list and
 *    taking a yes back are capabilities the mount serves
 *    (`services/connectors/owner-access/`, DOR-4978).
 * 8. **Writes back** (`/connections/:id/writes-back`): the person's switch that lets an agent
 *    that only read an app write back to it without asking (DOR-4794).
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
  createConnectorProvidersRoutes,
  type ConnectorProvidersRouterDeps,
} from './connector-providers.js';
import {
  createConnectorResourcesRoutes,
  type ConnectorResourcesRouterDeps,
} from './connector-resources.js';
import { createConnectorHoldRoutes, type ConnectorHoldRouterDeps } from './connector-holds.js';
import {
  createMiniAppAccessPageRoutes,
  type MiniAppAccessPageRouterDeps,
} from './mini-app-access-page.js';
import {
  createConnectorWritesBackRoutes,
  type ConnectorWritesBackRouterDeps,
} from './connector-writes-back.js';

/** What the connector groups read, one entry per group. */
export interface ConnectorRoutesDeps {
  /** Provider keys and their status (`/providers`). */
  providers: ConnectorProvidersRouterDeps;
  /** The owner's notification setup (`/connections/:id/events/*`). */
  events: ConnectorEventsRouterDeps;
  /** Owner reviews, agent requests and grant changes. */
  management: ConnectorManagementRouterDeps;
  /** The catalog, the owner's accounts and their sign-in flows. */
  resources: ConnectorResourcesRouterDeps;
  /** Program execution and usage; set once the capability registry is composed. */
  execution?: ConnectorExecutionRouterDeps;
  /** Cancelling an agent's action while it waits out its cancel window (`/holds`). */
  holds?: ConnectorHoldRouterDeps;
  /** The page outside the app where a person gives a mini app a yes (`/mini-app-access`). */
  miniAppAccess?: MiniAppAccessPageRouterDeps;
  /** Whether an agent that only read an app may write back to it unasked (DOR-4794). */
  writesBack?: ConnectorWritesBackRouterDeps;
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
  app.route('/providers', createConnectorProvidersRoutes(deps.providers));
  app.route('/', createConnectorEventsRoutes(deps.events));
  app.route('/', createConnectorManagementRoutes(deps.management));
  app.route('/', createConnectorResourcesRoutes(deps.resources));
  if (deps.execution) app.route('/', createConnectorExecutionRoutes(deps.execution));
  if (deps.holds) app.route('/', createConnectorHoldRoutes(deps.holds));
  // The spending writes are `connectors.set_spending_*` on the capability mount (DOR-4978).
  if (deps.writesBack) app.route('/', createConnectorWritesBackRoutes(deps.writesBack));
  if (deps.miniAppAccess) app.route('/', createMiniAppAccessPageRoutes(deps.miniAppAccess));
  return app;
}
