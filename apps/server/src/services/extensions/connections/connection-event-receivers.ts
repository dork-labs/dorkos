/**
 * Which mini app may receive a connected app's events (spec
 * `one-wake-and-watchers` §10.3): the check the owner's subscribe route makes
 * before a subscription names a mini app.
 *
 * @module services/extensions/connections/connection-event-receivers
 */
import type { Db } from '@dorkos/db';
import type { ExtensionRecord } from '@dorkos/extension-api';
import type { ExtensionApprovals } from '../extension-load-policy.js';
import { originOf } from './extension-connections-ctx.js';

/**
 * The event types `record` declares for `service` under
 * `serverCapabilities.connections[].events`. Read defensively: a manifest
 * schema without the field yet, or a value that isn't a list of strings,
 * declares nothing.
 *
 * @param record - The extension copy.
 * @param service - The connection's service id, e.g. `github`.
 */
function declaredEvents(record: ExtensionRecord, service: string): string[] {
  const connections = record.manifest.serverCapabilities?.connections ?? [];
  const declaration = connections.find((entry) => entry.service === service) as
    { events?: unknown } | undefined;
  const events = declaration?.events;
  return Array.isArray(events)
    ? events.filter((event): event is string => typeof event === 'string' && event.length > 0)
    : [];
}

/** One mini app Settings may offer as a destination for a connection's events. */
interface ConnectionEventReceiver {
  id: string;
  name: string;
  eventTypes: string[];
}

/**
 * The running mini apps that may receive events from `service`, each with the
 * event types it declares: the same check as
 * {@link whyNotReceiveConnectionEvent}, for every type at once, so Settings
 * offers only what the subscribe route accepts.
 *
 * @param records - The installed extension copies.
 * @param approvals - `config.extensions`, or its approval fields.
 * @param service - The connection's service id.
 */
export function connectionEventReceivers(
  records: readonly ExtensionRecord[],
  approvals: ExtensionApprovals,
  service: string
): ConnectionEventReceiver[] {
  return records.flatMap((record) => {
    if (record.status !== 'active') return [];
    const eventTypes = [...new Set(declaredEvents(record, service))];
    if (eventTypes.length === 0 || originOf(record, approvals).origin === null) return [];
    return [{ id: record.id, name: record.manifest.name, eventTypes }];
  });
}

/**
 * Why the mini app `extensionId` may not receive `eventType` from `service`, or
 * `null` when it may: it is installed (else `uninstalled`), declares that event
 * type for that service (else `type_undeclared`), and its copy may hold a grant
 * by today's rule, {@link originOf} (else `copy_changed`).
 *
 * @param records - The installed extension copies.
 * @param approvals - `config.extensions`, or its approval fields.
 * @param extensionId - The mini app the owner named.
 * @param service - The connection's service id.
 * @param eventType - The event type of the subscription.
 */
export function whyNotReceiveConnectionEvent(
  records: readonly ExtensionRecord[],
  approvals: ExtensionApprovals,
  extensionId: string,
  service: string,
  eventType: string
): 'uninstalled' | 'type_undeclared' | 'copy_changed' | null {
  const record = records.find((candidate) => candidate.id === extensionId);
  if (!record) return 'uninstalled';
  if (!declaredEvents(record, service).includes(eventType)) return 'type_undeclared';
  return originOf(record, approvals).origin === null ? 'copy_changed' : null;
}

/**
 * Whether the mini app `extensionId` still holds a live (not revoked) read
 * grant on `connectionId`. A routed event is delivered only while it does.
 *
 * @param db - The machine store.
 * @param extensionId - The mini app.
 * @param connectionId - The connection the event came from.
 */
export function holdsLiveReadGrant(db: Db, extensionId: string, connectionId: string): boolean {
  const row = db.$client
    .prepare(
      `SELECT 1 FROM connection_operation_grants g
       JOIN connector_operation_revisions r ON r.id = g.operation_revision_id
       WHERE g.subject_type = 'extension' AND g.extension_id = ? AND g.connection_id = ?
       AND g.revoked_at IS NULL AND r.capability_classification = 'read' LIMIT 1`
    )
    .get(extensionId, connectionId);
  return row !== undefined;
}
