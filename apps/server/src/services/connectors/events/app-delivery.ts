/**
 * Hand a routed event to its mini app (spec `one-wake-and-watchers` §10.3).
 * The delivery worker calls this before its `agent` branch, so a routed event
 * never reaches DorkBot's or any agent's chat.
 *
 * At least once: the row is marked delivered only after the mini app's handler
 * resolves. A handler that throws, takes longer than {@link APP_EVENT_BOUND_MS},
 * or a mini app that is off, leaves the row for the worker's retry until the
 * delivery window ends and it expires.
 *
 * @module services/connectors/events/app-delivery
 */
import type { Db } from '@dorkos/db';
import type { ConnectorEventContent } from '@dorkos/shared/connector-event-schemas';
import type { ConnectorEventInboxStore, LeasedConnectorEvent } from '../event-inbox-store.js';
import type {
  ConnectionEventForApp,
  ExtensionConnectionEvents,
} from '../../extensions/connections/extension-connection-events.js';
import type { ActiveEventSubscription } from './subscription-store.js';
import type { AppRouteEndReason } from './app-route-audit.js';

/**
 * How long one routed event may take before it counts as not delivered. Well
 * under the worker's 25 s pass and its 60 s row lease, so a slow mini app
 * never holds a pass, and the row is still leased when the retry is recorded.
 * The isolated child's own bound (`CONNECTION_EVENT_BOUND_MS`) matches it.
 */
const APP_EVENT_BOUND_MS = 10_000;

/**
 * Why a delivery check refused a routed event. An approval that lapsed is ended
 * where it lapses, and a removed mini app through the removal port; the check
 * sees only what is left.
 */
export type DeliveryRefusal = Exclude<AppRouteEndReason, 'approval_lapsed' | 'uninstalled'>;

/** The copy and the event a delivery check reads. */
interface AppEventCheck {
  extensionId: string;
  connectionId: string;
  /** The connection's service id, e.g. `github`. */
  service: string;
  eventType: string;
}

/**
 * Where routed events meet their mini app. Startup wires the extension side;
 * this folder never imports it at runtime.
 */
export interface AppEventDelivery {
  /** The registry of mini app handlers. */
  events: Pick<ExtensionConnectionEvents, 'deliver'>;
  /**
   * Why the mini app's copy as it is now may no longer receive this event, or
   * `null` when it may: its origin may hold a grant, it still declares the
   * event type for the service, and it still holds a live read grant for the
   * connection. `not_ready` when the extension list has no copy of it right
   * now (its first scan hasn't finished, or a start failed): the event waits
   * and nothing ends. Synchronous, so it joins the worker's final authority check.
   */
  whyRefused(check: AppEventCheck): DeliveryRefusal | 'not_ready' | null;
  /** Stage the hosted removal of one revoked managed generation, in the caller's transaction. */
  stage(subscriptionId: string, scopeVersion: number): void;
}

/** Why a routed event was not delivered yet; the worker retries it at its longest step. */
export class AppEventNotDeliveredError extends Error {
  constructor(readonly reason: 'no_handler' | 'not_ready') {
    super('The mini app is not taking events right now.');
  }
}

/**
 * The error for a mini app that isn't there to take an event. It spends no
 * attempt, so the app can come back within the delivery window; the window
 * still ends it.
 *
 * @param db - The machine store the inbox lives in.
 * @param row - The leased row.
 * @param reason - Off (no handler) or not in the extension list yet.
 */
export function appNotThere(
  db: Db,
  row: LeasedConnectorEvent,
  reason: AppEventNotDeliveredError['reason']
): AppEventNotDeliveredError {
  db.$client
    .prepare(
      'UPDATE connector_event_inbox SET attempt_count = MAX(attempt_count - 1, 0) WHERE id = ? AND lease_owner = ?'
    )
    .run(row.id, row.leaseOwner);
  return new AppEventNotDeliveredError(reason);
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
  /** The worker's pass; when it aborts, the delivery stops waiting at once. */
  signal: AbortSignal;
  now: () => string;
}

/** Settle with `work`, or reject as soon as `signal` aborts, whichever is first. */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  const stopped = () => new Error('The mini app took too long with an event.');
  if (signal.aborted) return Promise.reject(stopped());
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(stopped());
    signal.addEventListener('abort', onAbort, { once: true });
    void work.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

/**
 * Deliver one routed event to its mini app and record it.
 *
 * @throws AppEventNotDeliveredError when the mini app has no handler (it is off or stopped).
 * @throws when the handler threw, or it took longer than the bound or the
 *   worker's pass; the worker schedules a retry for each.
 */
export async function deliverToApp(input: AppDeliveryInput): Promise<void> {
  const { row, scope, extensionId, content, inbox, db } = input;
  const receivedAt = db.$client
    .prepare('SELECT received_at FROM connector_event_inbox WHERE id = ?')
    .get(row.id) as { received_at: string } | undefined;
  const bound = new AbortController();
  const timer = setTimeout(() => bound.abort(), APP_EVENT_BOUND_MS);
  timer.unref?.();
  // The handler is told too (an isolated child cancels its call), but the
  // worker never waits on it past the bound, whatever the handler does.
  const signal = AbortSignal.any([input.signal, bound.signal]);
  let result: Awaited<ReturnType<AppDeliveryInput['apps']['deliver']>>;
  try {
    const event: ConnectionEventForApp = {
      eventId: row.id,
      service: scope.toolkit,
      eventType: scope.definition.eventType,
      title: content.title,
      text: content.text,
      fields: content.version === 2 ? content.fields : {},
      receivedAt: receivedAt?.received_at ?? input.now(),
    };
    result = await untilAborted(input.apps.deliver(extensionId, event, signal), signal);
  } finally {
    clearTimeout(timer);
  }
  if (result === 'no_handler') throw appNotThere(db, row, 'no_handler');
  // The handler ran; a changed authority now means the app saw it, so it is
  // recorded as delivered when the lease still holds and dropped otherwise.
  if (!input.authorize()) return;
  if (inbox.markDispatched(row.id, row.leaseOwner, input.now()))
    inbox.complete(row.id, row.leaseOwner, input.now(), `app:${extensionId}:${row.id}`);
}
