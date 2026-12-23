/**
 * The one subscription row a receive scope maps onto, split out of the store.
 *
 * The match key is the account, update, agent, destination, filter and the
 * mini app the events go to (spec `one-wake-and-watchers` §10.3). A mini app's
 * subscription names the owner's DorkBot as both agent and destination, so
 * without the mini app in the key it would take over DorkBot's own row (or
 * another app's). With it, a routed row matches only a request for the same
 * mini app, and every other request gets its own row.
 *
 * @module services/connectors/events/subscription-match
 */
import type { Db } from '@dorkos/db';
import type { ConnectorReceiveScope } from '@dorkos/shared/connector-event-schemas';

/** The stored columns a proposal reads from a matching row. */
interface MatchingSubscriptionRow {
  id: string;
  scope_version: number;
  enabled: number;
  revoked_at: string | null;
  removed_at: string | null;
  definition_id: string | null;
  binding_id: string | null;
}

/**
 * Find the row for one exact scope.
 *
 * @param db - The machine store.
 * @param connectionId - The owned connection.
 * @param eventType - The update.
 * @param request - The agent and destination asked for.
 * @param filterHash - The stored filter's hash.
 * @param routedTo - The mini app receiving the events, or `''` for an ordinary subscription.
 */
export function matchingSubscription(
  db: Db,
  connectionId: string,
  eventType: string,
  request: ConnectorReceiveScope,
  filterHash: string,
  routedTo: string
): MatchingSubscriptionRow | undefined {
  return db.$client
    .prepare(
      `SELECT id, scope_version, enabled, revoked_at, removed_at, definition_id, binding_id
      FROM connector_event_subscriptions WHERE connection_id = ? AND event_type = ?
      AND agent_id = ? AND destination_kind = ? AND destination_id = ? AND filter_hash = ?
      AND routed_extension_id = ?`
    )
    .get(
      connectionId,
      eventType,
      request.agentId,
      request.destination.kind,
      request.destination.id,
      filterHash,
      routedTo
    ) as MatchingSubscriptionRow | undefined;
}
