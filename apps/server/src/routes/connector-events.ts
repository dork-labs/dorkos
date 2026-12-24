/**
 * The owner's choice of an app's updates and the write-only signing setup, by hand. What an app
 * offers, the ones set up, where they come in and removing one are capabilities the mount serves
 * (`services/connectors/events/owner-event-capabilities.ts`, DOR-4978).
 */
import { createHash } from 'node:crypto';
import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { z } from 'zod';
import { stableStringify } from '@dorkos/shared/capabilities';
import {
  ConfigureConnectionEventSourceSchema,
  ConnectionEventSourceStatusSchema,
  ConnectionEventSubscriptionSchema,
  CreateConnectionEventSubscriptionSchema,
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
  miniAppName,
  receiverNames,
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
  grants: ConnectorEventGrantPort;
  settings: Pick<ConnectorEventSettingsService, 'describe' | 'configure'>;
  managed: ManagedEventConsentAuthority;
  /** The mini apps a subscription may name (§10.3); without it, naming one is refused. */
  miniApps?: ConnectorEventMiniApps;
}

/** A mini app that can't read the connection it would get updates from. */
const NO_READ_GRANT = 'That mini app can’t read this app yet. Give it access first.';

/** A mini app's updates go to DorkBot, and there is no DorkBot here (spec `send-to-an-agent` §13.1). */
const MINI_APP_NEEDS_DORKBOT = 'A mini app’s updates need DorkBot, and this server has no DorkBot.';

/**
 * Expose the owner's held notification writes separately from signed machine ingress and agent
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
  const named = receiverNames(deps);
  router.post(`${prefix}/subscriptions`, async (c) => {
    const owner = resolveConnectorOperator(c, deps);
    if (owner instanceof Response) return owner;
    const { requestId, manageExistingTrigger, extensionId, ...asked } =
      CreateConnectionEventSubscriptionSchema.parse(readJsonBody(c));
    const connectionId = c.req.param('connectionId');
    const scope = extensionId ? miniAppScope(deps, owner, connectionId, extensionId, asked) : asked;
    if (scope === 'no_read_grant')
      return problem(c, 'destination_unavailable', { detail: NO_READ_GRANT });
    if (scope === 'needs_dorkbot')
      return problem(c, 'destination_unavailable', { detail: MINI_APP_NEEDS_DORKBOT });
    if (scope instanceof Error) return answerEventsError(scope, c);
    const reviewId = `owner-event:${createHash('sha256').update(stableStringify(owner)).digest('hex')}:${requestId}`;
    // Sending an app's updates to an agent waits for the owner (DOR-4355). A
    // held one runs outside this router, so it answers its own errors.
    return runFrontDoorWrite(c, {
      kind: 'connection.grant',
      target: connectionId,
      input: {
        op: 'receive-updates',
        connectionId,
        reviewId,
        manageExistingTrigger,
        scope,
        ...(extensionId && { extensionId }),
      },
      // The input carries `extensionId`, so a held subscribe commits only for
      // the mini app the card named.
      reason: extensionId
        ? `Send updates from this app to the mini app ${miniAppName(deps, extensionId)}.`
        : 'Send updates from this app to one of your agents.',
      subject: CONNECTED_APPS,
      run: async () => {
        try {
          const result = await deps.grants.approve(
            owner,
            {
              reviewId,
              scopes: [{ ...scope, connectionId: connectionId as never }],
              manageExistingTriggers: manageExistingTrigger,
              ...(extensionId && { extensionId }),
            },
            AbortSignal.timeout(30_000)
          );
          if (result.state === 'unavailable' || result.selections.length !== 1)
            throw new ConnectorSubscriptionError('definition_changed');
          const subscription = deps.store.get(
            owner,
            connectionId,
            result.selections[0]!.subscriptionId
          );
          return c.json(
            ConnectionEventSubscriptionSchema.parse(named(subscription)),
            subscription.state === 'active' ? 201 : 202
          );
        } catch (error) {
          return answerEventsError(error as Error, c);
        }
      },
    });
  });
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

/**
 * The scope a mini app's subscription is made with: the owner's DorkBot as its
 * agent and destination, since it acts for no agent (§10.3). Refused unless the
 * mini app declares the event type for this connection's service, may hold a
 * grant, and holds a live read grant on this connection (`no_read_grant`), so
 * nothing is made that would end on its first event. With no DorkBot here
 * (it is off on this server, or not made yet) it says so (`needs_dorkbot`).
 */
function miniAppScope<T extends { definitionId: string; filter: Record<string, unknown> }>(
  deps: ConnectorEventsRouterDeps,
  owner: Parameters<ConnectorSubscriptionStore['connection']>[0],
  connectionId: string,
  extensionId: string,
  asked: T
):
  | (T & { agentId: string; destination: { kind: 'agent'; id: string } })
  | 'no_read_grant'
  | 'needs_dorkbot'
  | Error {
  if (!deps.miniApps) return new ConnectorSubscriptionError('destination_unavailable');
  const dorkBot = deps.miniApps.dorkBotId();
  if (!dorkBot) return 'needs_dorkbot';
  const scope = {
    ...asked,
    agentId: dorkBot,
    destination: { kind: 'agent' as const, id: dorkBot },
  };
  try {
    const connection = deps.store.connection(owner, connectionId);
    const [described] = deps.grants.describe(owner, [
      { ...scope, connectionId: connectionId as never },
    ]);
    if (
      !described ||
      !deps.miniApps.mayReceive(extensionId, connection.toolkit, described.eventType)
    )
      return new ConnectorSubscriptionError('destination_unavailable');
  } catch (error) {
    return error as Error;
  }
  return deps.miniApps.holdsReadGrant(extensionId, connectionId) ? scope : 'no_read_grant';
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
