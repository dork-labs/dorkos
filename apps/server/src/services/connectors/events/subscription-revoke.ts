/**
 * The one way a connection's end, or an agent's lost access, revokes event
 * subscriptions: each live row in scope is revoked at a new generation, and
 * every routed one among them gets its route-ended audit record (spec
 * `one-wake-and-watchers` §10.3), so no route ends without a trace.
 *
 * @module services/connectors/events/subscription-revoke
 */
import {
  and,
  connectorEventSubscriptions as subscriptions,
  eq,
  inArray,
  isNull,
  ne,
  sql,
  type Db,
  type DbTransaction,
} from '@dorkos/db';
import { auditRouteEnded, type ConnectionRouteEndReason } from './app-route-audit.js';

/** Which subscriptions one revoke ends: on these connections, of this agent, or both. */
interface RevokeScope {
  connectionIds?: readonly string[];
  agentId?: string;
}

/**
 * Revoke every live subscription in `scope` at a new generation, in the
 * caller's transaction, and record each routed one as ended with `reason`.
 *
 * @param tx - The caller's open transaction.
 * @param scope - The connections, the agent, or both.
 * @param now - When, as an ISO string.
 * @param reason - Why a routed one ended, for its audit record.
 */
export function revokeEventSubscriptions(
  tx: DbTransaction,
  scope: RevokeScope,
  now: string,
  reason: ConnectionRouteEndReason
): void {
  const where = and(
    scope.connectionIds ? inArray(subscriptions.connectionId, [...scope.connectionIds]) : undefined,
    scope.agentId === undefined ? undefined : eq(subscriptions.agentId, scope.agentId)
  );
  const routed = tx
    .select({
      subscriptionId: subscriptions.id,
      connectionId: subscriptions.connectionId,
      eventType: subscriptions.eventType,
      extensionId: subscriptions.routedExtensionId,
    })
    .from(subscriptions)
    .where(and(where, isNull(subscriptions.revokedAt), ne(subscriptions.routedExtensionId, '')))
    .all();
  tx.update(subscriptions)
    .set({
      enabled: false,
      revokedAt: now,
      scopeVersion: sql`${subscriptions.scopeVersion} + 1`,
      updatedAt: now,
    })
    .where(and(where, isNull(subscriptions.revokedAt)))
    .run();
  for (const facts of routed) auditRouteEnded(facts, reason);
}

/**
 * Revoke the subscriptions made under an event definition the service retired,
 * and record each live routed one as ended (`definition_changed`). The
 * generation stays: a new proposal under the current definition sets it.
 *
 * @param db - The machine store, inside the caller's transaction.
 * @param definitionId - The retired definition.
 * @param now - When, as an ISO string.
 */
export function retireDefinitionSubscriptions(db: Db, definitionId: string, now: string): void {
  const routed = db.$client
    .prepare(
      `SELECT id AS subscriptionId, connection_id AS connectionId, event_type AS eventType,
       routed_extension_id AS extensionId FROM connector_event_subscriptions
       WHERE definition_id = ? AND revoked_at IS NULL AND routed_extension_id <> ''`
    )
    .all(definitionId) as Parameters<typeof auditRouteEnded>[0][];
  db.$client
    .prepare(
      'UPDATE connector_event_subscriptions SET enabled = 0, revoked_at = ?, updated_at = ? WHERE definition_id = ?'
    )
    .run(now, now, definitionId);
  for (const facts of routed) auditRouteEnded(facts, 'definition_changed');
}
