/** Where a notification's events go (its one chat) and how the newest one went, for its owner. */
import {
  and,
  connectorEventInbox,
  connectorEventSubscriptions,
  eq,
  inArray,
  isNull,
  sessionMessageAcceptanceReceipts,
  type Db,
  type DbTransaction,
  type SessionMessageAcceptanceReceipt,
} from '@dorkos/db';
import type {
  ConnectionEventDeliveryProblem,
  ConnectionEventLastDelivery,
} from '@dorkos/shared/connector-event-schemas';

/**
 * The owner-facing reason behind one inbox failure code. Codes are written by
 * the inbox, the delivery worker and the private-session source adapter; any
 * code this does not name is the destination not being reachable.
 */
function deliveryProblem(failureCode: string | null): ConnectionEventDeliveryProblem {
  switch (failureCode) {
    case 'dispatch_outcome_unknown':
      return 'unknown_outcome';
    case 'dispatch_cancelled':
      return 'cancelled';
    case 'event_authority_changed':
      return 'changed';
    case 'event_destination_refused':
      return 'refused';
    default:
      return 'unreachable';
  }
}

/**
 * What happened to the newest event one notification received, in the few
 * outcomes an owner can act on, or null before its first event. Payload-free:
 * it reads only inbox state, never content.
 *
 * @param db - The DorkOS database.
 * @param subscriptionId - The notification.
 */
export function readLastDelivery(
  db: Db,
  subscriptionId: string
): ConnectionEventLastDelivery | null {
  const row = db.$client
    .prepare(
      `SELECT state, failure_code, received_at FROM connector_event_inbox
      WHERE subscription_id = ? ORDER BY received_at DESC, id DESC LIMIT 1`
    )
    .get(subscriptionId) as
    { state: string; failure_code: string | null; received_at: string } | undefined;
  if (!row) return null;
  const receivedAt = row.received_at;
  if (row.state === 'completed') return { outcome: 'delivered', receivedAt, problem: null };
  if (row.state === 'expired') return { outcome: 'failed', receivedAt, problem: 'expired' };
  const problem = deliveryProblem(row.failure_code);
  if (row.state === 'failed') return { outcome: 'failed', receivedAt, problem };
  // A received row with a failure on it is waiting out a backoff before its
  // next attempt; any other live state is simply on its way.
  if (row.state === 'received' && row.failure_code)
    return { outcome: 'retrying', receivedAt, problem };
  return { outcome: 'sending', receivedAt, problem: null };
}

/**
 * The chat an agent-bound notification last posted into, if it has one.
 *
 * @param db - The DorkOS database.
 * @param subscriptionId - The notification.
 */
export function readChatSession(db: Db, subscriptionId: string): string | undefined {
  const row = db.$client
    .prepare('SELECT session_id FROM connector_event_subscriptions WHERE id = ?')
    .get(subscriptionId) as { session_id: string | null } | undefined;
  return row?.session_id ?? undefined;
}

/** Keep a fresh notification chat only if the observed predecessor still owns the slot. */
export function keepChatSession(
  tx: DbTransaction,
  subscriptionId: string,
  sessionId: string,
  previous: string | undefined
): boolean {
  const kept = connectorEventSubscriptions.sessionId;
  const { changes } = tx
    .update(connectorEventSubscriptions)
    .set({ sessionId })
    .where(
      and(
        eq(connectorEventSubscriptions.id, subscriptionId),
        previous === undefined ? isNull(kept) : eq(kept, previous)
      )
    )
    .run();
  return changes === 1;
}

type EventAuthority = Pick<
  typeof connectorEventInbox.$inferSelect,
  'subscriptionId' | 'subscriptionVersion' | 'providerInstanceId'
>;

/** Compare and move the chat slot for a single active, still-authorized notification. */
export function rekeyKeptChatSession(
  tx: DbTransaction,
  from: string,
  to: string,
  assertDestinationUnowned: (hasKeptChat: boolean) => void,
  isCurrent: (event: EventAuthority, receipt: SessionMessageAcceptanceReceipt) => boolean
): void {
  const receipts = sessionMessageAcceptanceReceipts;
  const inbox = connectorEventInbox;
  const subscriptions = connectorEventSubscriptions;
  const [proof, competing] = tx
    .select({
      receipt: receipts,
      event: {
        subscriptionId: inbox.subscriptionId,
        subscriptionVersion: inbox.subscriptionVersion,
        providerInstanceId: inbox.providerInstanceId,
        state: inbox.state,
      },
    })
    .from(receipts)
    .innerJoin(inbox, eq(inbox.id, receipts.sourceId))
    .innerJoin(
      subscriptions,
      and(eq(subscriptions.id, inbox.subscriptionId), eq(subscriptions.sessionId, from))
    )
    .where(
      and(
        eq(receipts.sessionId, from),
        eq(receipts.sourceKind, 'connector_event'),
        inArray(receipts.state, ['dispatching', 'turn_started'])
      )
    )
    .limit(2)
    .all();
  if (!proof || competing) return;
  const { event, receipt } = proof;
  if (
    String(event.subscriptionVersion) !== receipt.sourceGeneration ||
    event.state !== (receipt.state === 'dispatching' ? 'dispatched' : 'completed') ||
    !isCurrent(event, receipt)
  )
    return;
  const destination = tx
    .select({ id: subscriptions.id })
    .from(subscriptions)
    .where(eq(subscriptions.sessionId, to))
    .get();
  assertDestinationUnowned(destination !== undefined);
  keepChatSession(tx, event.subscriptionId, to, from);
}
