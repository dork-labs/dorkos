/**
 * Hand a routed event to its mini app (spec `one-wake-and-watchers` §10.3).
 * The delivery worker calls this before its `agent` branch, so a routed event
 * never reaches DorkBot's or any agent's chat.
 *
 * At least once: the row is marked delivered only after the mini app's handler
 * resolves. A handler that throws, or a mini app that is off, leaves the row
 * for the worker's retry until the delivery window ends and it expires.
 *
 * @module services/connectors/events/app-delivery
 */
import type { Db } from '@dorkos/db';
import type { ConnectorEventContent } from '@dorkos/shared/connector-event-schemas';
import type { ConnectorEventInboxStore, LeasedConnectorEvent } from '../event-inbox-store.js';
import type { ExtensionConnectionEvents } from '../../extensions/connections/extension-connection-events.js';
import type { ActiveEventSubscription } from './subscription-store.js';

/** Why a routed event was not delivered yet; the worker retries it with its backoff. */
export class AppEventNotDeliveredError extends Error {
  constructor(readonly reason: 'no_handler') {
    super('The mini app is not taking events right now.');
  }
}

/** What {@link deliverToApp} needs from the worker. */
interface AppDeliveryInput {
  row: LeasedConnectorEvent;
  scope: ActiveEventSubscription;
  extensionId: string;
  content: ConnectorEventContent;
  inbox: ConnectorEventInboxStore;
  /** The machine store the inbox lives in. */
  db: Db;
  apps: Pick<ExtensionConnectionEvents, 'deliver'>;
  /** Whether the lease and the subscription are still current, checked after the handler resolves. */
  authorize: () => boolean;
  now: () => string;
}

/**
 * Deliver one routed event to its mini app and record it.
 *
 * @throws AppEventNotDeliveredError when the mini app has no handler (it is off or stopped).
 * @throws whatever the handler threw; the worker schedules a retry for both.
 */
export async function deliverToApp(input: AppDeliveryInput): Promise<void> {
  const { row, scope, extensionId, content, inbox, db } = input;
  const receivedAt = db.$client
    .prepare('SELECT received_at FROM connector_event_inbox WHERE id = ?')
    .get(row.id) as { received_at: string } | undefined;
  const result = await input.apps.deliver(extensionId, {
    eventId: row.id,
    service: scope.toolkit,
    eventType: scope.definition.eventType,
    title: content.title,
    text: content.text,
    fields: content.version === 2 ? content.fields : {},
    receivedAt: receivedAt?.received_at ?? input.now(),
  });
  if (result === 'no_handler') {
    // An app that is off spends no attempt, so it can come back within the
    // delivery window; the window still ends it.
    db.$client
      .prepare(
        'UPDATE connector_event_inbox SET attempt_count = MAX(attempt_count - 1, 0) WHERE id = ? AND lease_owner = ?'
      )
      .run(row.id, row.leaseOwner);
    throw new AppEventNotDeliveredError('no_handler');
  }
  // The handler ran; a changed authority now means the app saw it, so it is
  // recorded as delivered when the lease still holds and dropped otherwise.
  if (!input.authorize()) return;
  if (inbox.markDispatched(row.id, row.leaseOwner, input.now()))
    inbox.complete(row.id, row.leaseOwner, input.now(), `app:${extensionId}:${row.id}`);
}
