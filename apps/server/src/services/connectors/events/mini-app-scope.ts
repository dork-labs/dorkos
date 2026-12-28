/**
 * The scope a mini app's updates are set up with (spec `one-wake-and-watchers` §10.3): the owner's
 * DorkBot as agent and destination, since a mini app acts for no agent.
 *
 * @module services/connectors/events/mini-app-scope
 */
import type { ConnectorReceiveScope } from '@dorkos/shared/connector-event-schemas';
import type { ConnectorOwnerAuthority } from '../../core/connections-lease/index.js';
import type { ConnectorEventMiniApps } from './event-receivers.js';
import type { ConnectorEventGrantPort } from './grant-port.js';
import {
  ConnectorSubscriptionError,
  type ConnectorSubscriptionStore,
} from './subscription-store.js';

/** Why a mini app can't be sent updates: it can't read the app, or there is no DorkBot here. */
export type MiniAppScopeRefusal = 'no_read_grant' | 'needs_dorkbot';

/** What the owner asked for, without the account the path names. */
type AskedScope = Omit<ConnectorReceiveScope, 'connectionId'>;

/** What checking a mini app reads. */
interface MiniAppScopeDeps {
  readonly store: Pick<ConnectorSubscriptionStore, 'connection'>;
  readonly grants: Pick<ConnectorEventGrantPort, 'describe'>;
  readonly miniApps?: ConnectorEventMiniApps;
}

/**
 * The scope a mini app's subscription is made with. Refused unless the mini app declares the event
 * type for this connection's service, may hold a grant, and holds a live read grant on this
 * connection (`no_read_grant`), so nothing is made that would end on its first event. With no
 * DorkBot here (it is off on this server, or not made yet) it says so (`needs_dorkbot`).
 *
 * @param deps - The subscription store, the grants and the mini apps, if wired.
 * @param owner - The owner the bar resolved.
 * @param connectionId - The connected account.
 * @param extensionId - The mini app.
 * @param asked - The scope as the owner sent it; its agent and destination are replaced.
 * @throws ConnectorSubscriptionError when the mini app may not receive it, or the store's refusal.
 */
export function miniAppScope(
  deps: MiniAppScopeDeps,
  owner: ConnectorOwnerAuthority,
  connectionId: string,
  extensionId: string,
  asked: AskedScope
): AskedScope | MiniAppScopeRefusal {
  if (!deps.miniApps) throw new ConnectorSubscriptionError('destination_unavailable');
  const dorkBot = deps.miniApps.dorkBotId();
  if (!dorkBot) return 'needs_dorkbot';
  const scope = {
    ...asked,
    agentId: dorkBot,
    destination: { kind: 'agent' as const, id: dorkBot },
  };
  const connection = deps.store.connection(owner, connectionId);
  const [described] = deps.grants.describe(owner, [
    { ...scope, connectionId: connectionId as never },
  ]);
  if (!described || !deps.miniApps.mayReceive(extensionId, connection.toolkit, described.eventType))
    throw new ConnectorSubscriptionError('destination_unavailable');
  return deps.miniApps.holdsReadGrant(extensionId, connectionId) ? scope : 'no_read_grant';
}
