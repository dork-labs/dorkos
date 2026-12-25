/**
 * Who a connection's notifications go to, in the words the owner reads (spec
 * `one-wake-and-watchers` §10.3): the mini app a routed subscription goes to, and the mini apps
 * Settings may offer. Shared by the hand subscribe route (`routes/connector-events.ts`) and the
 * capability mount's notification doors (`owner-event-capabilities.ts`), so both name a mini app
 * the same way.
 *
 * @module services/connectors/events/event-receivers
 */
import type {
  ConnectionEventSourceStatus,
  ConnectionEventSubscription,
} from '@dorkos/shared/connector-event-schemas';
import { miniAppDisplayName } from '@dorkos/shared/untrusted-text';
import { ConnectorEventAppRoutes } from './app-routes.js';
import type { ConnectorSubscriptionStore } from './subscription-store.js';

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

/** What naming a receiver reads: the subscription store's database and the mini apps, if wired. */
export interface EventReceiverDeps {
  readonly store: Pick<ConnectorSubscriptionStore, 'db'>;
  /** The mini apps a subscription may name; without it, none are named or offered. */
  readonly miniApps?: ConnectorEventMiniApps;
}

/**
 * A mini app's manifest name, cleaned and capped, for the words the owner
 * reads. Its id stands in when the name is gone or cleans to nothing.
 *
 * @param deps - The mini apps, if wired.
 * @param extensionId - The mini app's id.
 */
export function miniAppName(
  deps: Pick<EventReceiverDeps, 'miniApps'>,
  extensionId: string
): string {
  return miniAppDisplayName(deps.miniApps?.nameOf(extensionId), extensionId);
}

/**
 * Names the mini app a routed subscription goes to, so Settings lists it under
 * that app and never as DorkBot's (§10.3). An agent's own comes back as it is.
 *
 * @param deps - The store and the mini apps.
 */
export function receiverNames(
  deps: EventReceiverDeps
): (subscription: ConnectionEventSubscription) => ConnectionEventSubscription {
  const routes = new ConnectorEventAppRoutes(deps.store.db);
  return (subscription) => {
    const id = routes.routedExtensionOf(subscription.id);
    if (!id) return subscription;
    return { ...subscription, miniApp: { id, name: miniAppName(deps, id) } };
  };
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
 *
 * @param deps - The mini apps, if wired.
 * @param service - The connection's service.
 * @param connectionId - The connection.
 */
export function receiversOf(
  deps: Pick<EventReceiverDeps, 'miniApps'>,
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
