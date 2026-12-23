/**
 * One audit record for each move of a subscription routed to a mini app (spec
 * `one-wake-and-watchers` §10.3): the owner routing it, each automatic end
 * with its reason, and the owner's delete. A record holds ids, the event type
 * and the reason only, never an event's text, a token or a payload.
 *
 * The audit trail lives in another domain, so startup hands its writer in
 * once; before that (and in a test that sets none) nothing is recorded.
 *
 * @module services/connectors/events/app-route-audit
 */
import type { Db } from '@dorkos/db';
import type { RecordAuditInput } from '../../record/audit/audit-trail.js';

/** Why a routed subscription ended without the owner deleting it, as the mini app side sees it. */
export type AppRouteEndReason =
  'uninstalled' | 'approval_lapsed' | 'grant_removed' | 'copy_changed' | 'type_undeclared';

/**
 * Why a revoke on the connection side ended one: the connection was removed,
 * DorkBot's access to it went, or the service retired the event's definition.
 */
export type ConnectionRouteEndReason =
  'connection_removed' | 'grant_removed' | 'definition_changed';

/** What every record names: the subscription, its connection, event type and mini app. */
interface RouteFacts {
  subscriptionId: string;
  connectionId: string;
  eventType: string;
  extensionId: string;
}

let write: ((input: RecordAuditInput) => void) | undefined;

/**
 * Set the audit writer, once at startup.
 *
 * @param writer - The audit trail's writer (`recordAudit`).
 */
export function setAppRouteAudit(writer: (input: RecordAuditInput) => void): void {
  write = writer;
}

/**
 * The facts of a routed subscription, or `undefined` for one that isn't routed.
 *
 * @param db - The machine store, or the caller's open transaction's store.
 * @param subscriptionId - The subscription.
 */
export function routeFactsOf(db: Db, subscriptionId: string): RouteFacts | undefined {
  const row = db.$client
    .prepare(
      `SELECT connection_id, event_type, routed_extension_id FROM connector_event_subscriptions
       WHERE id = ? AND routed_extension_id <> ''`
    )
    .get(subscriptionId) as
    { connection_id: string; event_type: string; routed_extension_id: string } | undefined;
  return row
    ? {
        subscriptionId,
        connectionId: row.connection_id,
        eventType: row.event_type,
        extensionId: row.routed_extension_id,
      }
    : undefined;
}

function record(
  facts: RouteFacts,
  move: Pick<RecordAuditInput, 'action' | 'operation' | 'summary' | 'reason'>
): void {
  write?.({
    ...move,
    target: { type: 'connection-event-subscription', id: facts.subscriptionId },
    outcome: 'ok',
    change: [
      { field: 'connection', after: facts.connectionId },
      { field: 'eventType', after: facts.eventType },
      { field: 'extension', after: facts.extensionId },
    ],
  });
}

/**
 * Record the owner routing a subscription to a mini app. Who acted comes from
 * the request's scope.
 *
 * @param facts - The routed subscription.
 */
export function auditRouteCreated(facts: RouteFacts): void {
  record(facts, {
    action: 'connectors.event_route_created',
    operation: 'create',
    summary: 'Sent an app’s updates to a mini app',
  });
}

/**
 * Record a routed subscription that ended on its own, with why.
 *
 * @param facts - The routed subscription.
 * @param reason - Why it ended.
 */
export function auditRouteEnded(
  facts: RouteFacts,
  reason: AppRouteEndReason | ConnectionRouteEndReason
): void {
  record(facts, {
    action: 'connectors.event_route_ended',
    operation: 'remove',
    reason,
    summary: 'A mini app stopped getting an app’s updates',
  });
}

/**
 * Record the owner deleting a routed subscription.
 *
 * @param facts - The routed subscription.
 */
export function auditRouteRemoved(facts: RouteFacts): void {
  record(facts, {
    action: 'connectors.event_route_removed',
    operation: 'remove',
    summary: 'Stopped sending an app’s updates to a mini app',
  });
}
