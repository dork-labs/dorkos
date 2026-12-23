/**
 * Which mini app may receive a connected app's events (spec
 * `one-wake-and-watchers` §10.3): the check the owner's subscribe route makes
 * before a subscription names a mini app.
 *
 * @module services/extensions/connections/connection-event-receivers
 */
import type { ExtensionRecord } from '@dorkos/extension-api';
import type { ExtensionApprovals } from '../extension-load-policy.js';
import { originOf } from './extension-connections-ctx.js';

/**
 * Whether `record` declares `eventType` for `service` under
 * `serverCapabilities.connections[].events`. Read defensively: a manifest
 * schema without the field yet, or a value that isn't a list of strings,
 * declares nothing.
 *
 * @param record - The extension copy.
 * @param service - The connection's service id, e.g. `github`.
 * @param eventType - The event type the owner picked.
 */
function declaresEvent(record: ExtensionRecord, service: string, eventType: string): boolean {
  const connections = record.manifest.serverCapabilities?.connections ?? [];
  const declaration = connections.find((entry) => entry.service === service) as
    { events?: unknown } | undefined;
  const events = declaration?.events;
  return Array.isArray(events) && events.some((event) => event === eventType);
}

/**
 * Whether the mini app `extensionId` may receive `eventType` from `service`:
 * it is installed, declares that event type for that service, and its copy may
 * hold a grant by today's rule ({@link originOf}).
 *
 * @param records - The installed extension copies.
 * @param approvals - `config.extensions`, or its approval fields.
 * @param extensionId - The mini app the owner named.
 * @param service - The connection's service id.
 * @param eventType - The event type of the subscription.
 */
export function mayReceiveConnectionEvent(
  records: readonly ExtensionRecord[],
  approvals: ExtensionApprovals,
  extensionId: string,
  service: string,
  eventType: string
): boolean {
  const record = records.find((candidate) => candidate.id === extensionId);
  if (!record || !declaresEvent(record, service, eventType)) return false;
  return originOf(record, approvals).origin !== null;
}
