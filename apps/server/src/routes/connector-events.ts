/**
 * Who may ask for anything under one connection's notifications. What an app offers, the ones set
 * up, choosing them, where they come in, saving their signing secret and removing one are
 * capabilities the mount serves (`services/connectors/events/owner-event-capabilities.ts`,
 * DOR-4978); any other path here still asks for the owner before the `/api` 404.
 *
 * @module routes/connector-events
 */
import { Hono, type MiddlewareHandler } from 'hono';
import type { ApiEnv } from '../http/api-chain.js';
import type { ConnectorSubscriptionStore } from '../services/connectors/events/subscription-store.js';
import type { ConnectorSubscriptionService } from '../services/connectors/events/subscription-service.js';
import type { ConnectorEventMiniApps } from '../services/connectors/events/event-receivers.js';
import type {
  ConnectorEventGrantPort,
  ManagedEventConsentAuthority,
} from '../services/connectors/events/grant-port.js';
import type { ConnectorEventSettingsService } from '../services/connectors/events/settings-service.js';
import {
  resolveConnectorOperator,
  type ConnectorOwnerBoundaryDeps,
} from './connector-owner-boundary.js';

/**
 * The owner boundary, and the notification services the mount's doors read
 * (`connectionOwnerDeps.events`); no provider identity comes from a caller.
 */
export interface ConnectorEventsRouterDeps extends ConnectorOwnerBoundaryDeps {
  store: ConnectorSubscriptionStore;
  subscriptions: Pick<ConnectorSubscriptionService, 'discover' | 'remove'>;
  grants: ConnectorEventGrantPort;
  settings: Pick<ConnectorEventSettingsService, 'describe' | 'configure'>;
  managed: ManagedEventConsentAuthority;
  /** The mini apps a subscription may name (§10.3); without it, naming one is refused. */
  miniApps?: ConnectorEventMiniApps;
}

/**
 * Refuse every path under one connection's notifications to anyone but the owner.
 *
 * @param deps - The owner boundary.
 * @returns The guard, mounted at `/api/connectors`.
 */
export function createConnectorEventsRoutes(deps: ConnectorOwnerBoundaryDeps): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>();
  const prefix = '/connections/:connectionId/events';
  // As the Express prefix guard did. The mount answers its own paths before this runs.
  const guardPrefix: MiddlewareHandler<ApiEnv> = async (c, next) => {
    const owner = resolveConnectorOperator(c, deps);
    if (owner instanceof Response) return owner;
    await next();
  };
  router.use(prefix, guardPrefix);
  router.use(`${prefix}/*`, guardPrefix);
  return router;
}
