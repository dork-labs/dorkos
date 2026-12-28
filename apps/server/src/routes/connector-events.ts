/**
 * The write-only signing setup for an app's updates, by hand. What an app offers, the ones set up,
 * choosing them, where they come in and removing one are capabilities the mount serves
 * (`services/connectors/events/owner-event-capabilities.ts`, DOR-4978).
 */
import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { z } from 'zod';
import {
  ConfigureConnectionEventSourceSchema,
  ConnectionEventSourceStatusSchema,
} from '@dorkos/shared/connector-event-schemas';
import type { ApiEnv } from '../http/api-chain.js';
import { problem, readJsonBody } from '@dorkos/http-kit';
import { SUBSCRIPTION_PROBLEM, sendConnectorProblem } from './connector-problems.js';
import {
  ConnectorSubscriptionError,
  type ConnectorSubscriptionStore,
} from '../services/connectors/events/subscription-store.js';
import type { ConnectorSubscriptionService } from '../services/connectors/events/subscription-service.js';
import {
  receiversOf,
  type ConnectorEventMiniApps,
} from '../services/connectors/events/event-receivers.js';
import type {
  ConnectorEventGrantPort,
  ManagedEventConsentAuthority,
} from '../services/connectors/events/grant-port.js';
import type { ConnectorEventSettingsService } from '../services/connectors/events/settings-service.js';
import { managedCloudErrorResponse } from './managed-cloud-error.js';
import { CONNECTED_APPS } from './connector-step-up.js';
import { runFrontDoorWrite } from './front-door-step-up.js';
import {
  resolveConnectorOperator,
  type ConnectorOwnerBoundaryDeps,
} from './connector-owner-boundary.js';

/** Existing owner boundary plus exact event domain services; no provider identity comes from a caller. */
export interface ConnectorEventsRouterDeps extends ConnectorOwnerBoundaryDeps {
  store: ConnectorSubscriptionStore;
  /** Read by the mount's notification doors (`connectionOwnerDeps.events`). */
  subscriptions: Pick<ConnectorSubscriptionService, 'discover' | 'remove'>;
  /** Read by the mount's door that chooses updates. */
  grants: ConnectorEventGrantPort;
  settings: Pick<ConnectorEventSettingsService, 'describe' | 'configure'>;
  managed: ManagedEventConsentAuthority;
  /** The mini apps a subscription may name (§10.3); without it, naming one is refused. */
  miniApps?: ConnectorEventMiniApps;
}

/**
 * Expose the owner's held signing setup separately from signed machine ingress and agent
 * proposals.
 *
 * Every error a route here throws is answered by {@link answerEventsError}:
 * the notification routes have always had their own error answers, which no
 * other connector route shares.
 *
 * @param deps - The owner boundary and the notification services.
 * @returns The routes, mounted at `/api/connectors`.
 */
export function createConnectorEventsRoutes(deps: ConnectorEventsRouterDeps): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>();
  router.onError(answerEventsError);
  const prefix = '/connections/:connectionId/events';
  router.put(`${prefix}/source`, async (c) => {
    const owner = resolveConnectorOperator(c, deps);
    if (owner instanceof Response) return owner;
    const input = ConfigureConnectionEventSourceSchema.parse(readJsonBody(c));
    const connection = deps.store.connection(owner, c.req.param('connectionId'));
    // Drop the signing secret from the request before anything else can read it.
    c.set('body', undefined);
    (c.env.incoming as { body?: unknown }).body = undefined;
    const connectionId = c.req.param('connectionId');
    // A new signing secret waits for the owner (DOR-4355). The held statement
    // names where updates come in, never the secret.
    return runFrontDoorWrite(c, {
      kind: 'connection.credential',
      target: connectionId,
      input: { op: 'set-signing-secret', connectionId, publicOrigin: input.publicOrigin },
      reason: 'Save a new signing secret for this app’s updates.',
      subject: CONNECTED_APPS,
      run: async () => {
        try {
          return c.json(
            ConnectionEventSourceStatusSchema.parse({
              ...(await deps.settings.configure(owner, connection.providerInstanceId, input)),
              ...receiversOf(deps, connection.toolkit, connectionId),
            })
          );
        } catch (error) {
          return answerEventsError(error as Error, c);
        }
      },
    });
  });
  // Any other path under one connection's notifications still asks for the
  // owner first, as the Express prefix guard did, before the `/api` 404.
  // Registered after the routes, so a route answers before this runs.
  const guardPrefix: MiddlewareHandler<ApiEnv> = async (c, next) => {
    const owner = resolveConnectorOperator(c, deps);
    if (owner instanceof Response) return owner;
    await next();
  };
  router.use(prefix, guardPrefix);
  router.use(`${prefix}/*`, guardPrefix);
  return router;
}

/** The one answer for every error a notification route throws. */
function answerEventsError(error: Error, c: Context<ApiEnv>): Response {
  if (error instanceof z.ZodError) {
    // No `issues`: a refused signing secret must never echo back in a field's message.
    return problem(c, 'invalid_request', {
      detail: 'Check the notification settings and try again.',
    });
  }
  // A DorkOS account refusal says which one, before the generic outage.
  const managed = managedCloudErrorResponse(c, error);
  if (managed) return managed;
  if (!(error instanceof ConnectorSubscriptionError)) {
    return problem(c, 'temporarily_unavailable', {
      detail: 'Notifications aren’t available right now. Try again later.',
    });
  }
  return sendConnectorProblem(c, SUBSCRIPTION_PROBLEM[error.code], error);
}
