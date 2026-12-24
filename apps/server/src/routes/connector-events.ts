/** Owner-only notification discovery, explicit receive consent and write-only signing setup. */
import { createHash } from 'node:crypto';
import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { z } from 'zod';
import { stableStringify } from '@dorkos/shared/capabilities';
import {
  ConfigureConnectionEventSourceSchema,
  ConnectionEventDefinitionPageSchema,
  ConnectionEventSourceStatusSchema,
  ConnectionEventSubscriptionPageSchema,
  ConnectionEventSubscriptionSchema,
  CreateConnectionEventSubscriptionSchema,
  type ConnectionEventSourceStatus,
  type ConnectionEventSubscription,
} from '@dorkos/shared/connector-event-schemas';
import type { ApiEnv } from '../http/api-chain.js';
import { problem, readJsonBody } from '@dorkos/http-kit';
import { SUBSCRIPTION_PROBLEM, sendConnectorProblem } from './connector-problems.js';
import { readQuery } from '../http/request-query.js';
import {
  ConnectorSubscriptionError,
  type ConnectorSubscriptionStore,
} from '../services/connectors/events/subscription-store.js';
import type { ConnectorSubscriptionService } from '../services/connectors/events/subscription-service.js';
import { ConnectorEventAppRoutes } from '../services/connectors/events/app-routes.js';
import type {
  ConnectorEventGrantPort,
  ManagedEventConsentAuthority,
} from '../services/connectors/events/grant-port.js';
import type { ConnectorEventSettingsService } from '../services/connectors/events/settings-service.js';
import { managedCloudErrorResponse } from './managed-cloud-error.js';
import { CONNECTED_APPS } from './connector-step-up.js';
import { miniAppDisplayName } from '../services/extensions/connections/mini-app-words.js';
import { runFrontDoorWrite } from './front-door-step-up.js';
import { honoRequestFacts } from '../http/request-facts.js';
import { refuseNetworkUnlessOwnerLowers } from './network-owner-lowers.js';
import {
  resolveConnectorOperator,
  type ConnectorOwnerBoundaryDeps,
} from './connector-owner-boundary.js';

/** Existing owner boundary plus exact event domain services; no provider identity comes from a caller. */
export interface ConnectorEventsRouterDeps extends ConnectorOwnerBoundaryDeps {
  store: ConnectorSubscriptionStore;
  subscriptions: Pick<ConnectorSubscriptionService, 'discover' | 'remove'>;
  grants: ConnectorEventGrantPort;
  settings: Pick<ConnectorEventSettingsService, 'describe' | 'configure'>;
  managed: ManagedEventConsentAuthority;
  /** The mini apps a subscription may name (§10.3); without it, naming one is refused. */
  miniApps?: ConnectorEventMiniApps;
}

/** What the owner's subscribe route checks before a subscription names a mini app (§10.3). */
export interface ConnectorEventMiniApps {
  /** Whether the mini app is installed, declares `eventType` for `service`, and may hold a grant. */
  mayReceive(extensionId: string, service: string, eventType: string): boolean;
  /** The owner's DorkBot, the agent a mini app's subscription is made for, or `undefined`. */
  dorkBotId(): string | undefined;
  /** The mini app's name from its manifest, for the words the owner reads on a held card. */
  nameOf(extensionId: string): string | undefined;
  /** The running mini apps that may receive `service`'s events, for the Settings form. */
  receiversFor(service: string): ConnectionEventSourceStatus['miniApps'];
  /** Whether the mini app holds a live read grant on this one connection. */
  holdsReadGrant(extensionId: string, connectionId: string): boolean;
}

/** A mini app that can't read the connection it would get updates from. */
const NO_READ_GRANT = 'That mini app can’t read this app yet. Give it access first.';

/** A mini app's updates go to DorkBot, and there is no DorkBot here (spec `send-to-an-agent` §13.1). */
const MINI_APP_NEEDS_DORKBOT = 'A mini app’s updates need DorkBot, and this server has no DorkBot.';

const CursorSchema = z.object({ cursor: z.string().min(1).max(512).optional() }).strict();

/**
 * Expose owner notification actions separately from signed machine ingress and agent proposals.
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
  router.get(`${prefix}/definitions`, async (c) => {
    const owner = resolveConnectorOperator(c, deps);
    if (owner instanceof Response) return owner;
    const query = CursorSchema.parse(readQuery(c));
    const page = await deps.subscriptions.discover(
      owner,
      c.req.param('connectionId'),
      query.cursor,
      AbortSignal.timeout(30_000)
    );
    return c.json(ConnectionEventDefinitionPageSchema.parse(page));
  });
  router.get(`${prefix}/subscriptions`, (c) => {
    const owner = resolveConnectorOperator(c, deps);
    if (owner instanceof Response) return owner;
    const query = CursorSchema.parse(readQuery(c));
    const page = deps.store.list(owner, c.req.param('connectionId'), query.cursor);
    return c.json(
      ConnectionEventSubscriptionPageSchema.parse({
        ...page,
        subscriptions: page.subscriptions.map(named),
      })
    );
  });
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
  router.delete(`${prefix}/subscriptions/:subscriptionId`, async (c) => {
    const owner = resolveConnectorOperator(c, deps);
    if (owner instanceof Response) return owner;
    // Removing one only takes power away; from the network, only the owner's own sign-in (DOR-4977).
    const fromNetwork = refuseNetworkUnlessOwnerLowers(honoRequestFacts(c), false);
    if (fromNetwork) return problem(c, 'not_from_network', { detail: fromNetwork.error });
    const connectionId = c.req.param('connectionId');
    const subscriptionId = c.req.param('subscriptionId');
    deps.store.get(owner, connectionId, subscriptionId);
    const connection = deps.store.connection(owner, connectionId, false);
    const signal = AbortSignal.timeout(30_000);
    await deps.subscriptions.remove(owner, subscriptionId, signal);
    if (connection.mode === 'managed') {
      const revoked = deps.store.get(owner, connectionId, subscriptionId);
      // Local authority is already closed and the row is off the list, so the
      // owner's Remove has already happened. Telling the hosted side is the
      // existing outbox's job, which keeps retrying if this first try fails.
      await deps.managed.reconcile(subscriptionId, revoked.scopeVersion, signal).catch(() => false);
    }
    return c.body(null, 204);
  });
  router.get(`${prefix}/source`, (c) => {
    const owner = resolveConnectorOperator(c, deps);
    if (owner instanceof Response) return owner;
    const connection = deps.store.connection(owner, c.req.param('connectionId'), false);
    return c.json(
      ConnectionEventSourceStatusSchema.parse({
        ...deps.settings.describe(owner, connection.providerInstanceId),
        ...receiversOf(deps, connection.toolkit, c.req.param('connectionId')),
      })
    );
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
 * Names the mini app a routed subscription goes to, so Settings lists it under
 * that app and never as DorkBot's (§10.3). An agent's own comes back as it is.
 */
function receiverNames(
  deps: ConnectorEventsRouterDeps
): (subscription: ConnectionEventSubscription) => ConnectionEventSubscription {
  const routes = new ConnectorEventAppRoutes(deps.store.db);
  return (subscription) => {
    const id = routes.routedExtensionOf(subscription.id);
    if (!id) return subscription;
    return { ...subscription, miniApp: { id, name: miniAppName(deps, id) } };
  };
}

/**
 * A mini app's manifest name, cleaned and capped, for the words the owner
 * reads. Its id stands in when the name is gone or cleans to nothing.
 */
function miniAppName(deps: ConnectorEventsRouterDeps, extensionId: string): string {
  return miniAppDisplayName(deps.miniApps?.nameOf(extensionId), extensionId);
}

/** Plain code-unit order, the same on every machine whatever its locale. */
function byText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * The mini apps Settings may offer for `service`'s events (§10.3), only where a
 * subscribe naming one could pass: the check is wired, DorkBot is here, and the
 * mini app holds a live read grant on this connection. Sorted by name, then
 * id, so the same apps always come back in the same order.
 */
function receiversOf(
  deps: ConnectorEventsRouterDeps,
  service: string,
  connectionId: string
): Pick<ConnectionEventSourceStatus, 'miniApps'> {
  const check = deps.miniApps;
  if (!check?.dorkBotId()) return {};
  const miniApps = (check.receiversFor(service) ?? [])
    .filter((app) => check.holdsReadGrant(app.id, connectionId))
    .map((app) => ({ ...app, name: miniAppDisplayName(app.name, app.id) }))
    .sort((a, b) => byText(a.name, b.name) || byText(a.id, b.id));
  return miniApps.length ? { miniApps } : {};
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
