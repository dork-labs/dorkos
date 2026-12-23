/**
 * The install's own table that sends a subscription's events to a mini app
 * instead of an agent (spec `one-wake-and-watchers` §10.3). The hosted side
 * sees such a subscription as an ordinary one for the owner's DorkBot; only
 * this table, read and written from `services/connectors/events/` alone, knows
 * a mini app receives it.
 *
 * - Whether a subscription is routed is decided by its own immutable
 *   `routed_extension_id` column, set when the row is created. The route row
 *   must agree with it; a routed subscription whose route row is missing or
 *   names another app is refused, never handed to an agent's chat.
 * - A route row is never moved to another mini app and never taken off a
 *   live subscription; every end revokes the subscription and keeps the row.
 *
 * @module services/connectors/events/app-routes
 */
import { randomUUID } from 'node:crypto';
import type { Db } from '@dorkos/db';
import { ConnectorSubscriptionError } from './subscription-store.js';
import {
  auditRouteCreated,
  auditRouteEnded,
  routeFactsOf,
  type AppRouteEndReason,
} from './app-route-audit.js';

/** One subscription a review selected, as {@link ConnectorEventAppRoutes.claim} reads it. */
interface RoutedSelection {
  selection: { subscriptionId: string };
}

/** A subscription a removed mini app held, now revoked at `scopeVersion`. */
interface EndedAppSubscription {
  subscriptionId: string;
  scopeVersion: number;
  /** Whether the hosted side must be told: a managed connection's subscription. */
  managed: boolean;
}

/** Where one subscription's events go, read from its own column and its route row. */
type SubscriptionRoute =
  | { kind: 'agent' }
  | { kind: 'app'; extensionId: string }
  /** Routed, but the route row is missing or disagrees: deliver nothing. */
  | { kind: 'refused' };

/** Read and write the route rows. Every method is synchronous, so it joins the caller's transaction. */
export class ConnectorEventAppRoutes {
  constructor(private readonly db: Db) {}

  /**
   * Where a subscription's events go. The subscription's own column decides
   * whether it is routed; the route row must name the same mini app. A route
   * row under an ordinary subscription is refused too, never trusted.
   */
  routeOf(subscriptionId: string): SubscriptionRoute {
    const row = this.db.$client
      .prepare(
        `SELECT s.routed_extension_id AS routed, r.extension_id AS route
         FROM connector_event_subscriptions s
         LEFT JOIN connector_event_app_routes r ON r.subscription_id = s.id WHERE s.id = ?`
      )
      .get(subscriptionId) as { routed: string; route: string | null } | undefined;
    if (!row) return { kind: 'refused' };
    if (row.routed === '') return row.route === null ? { kind: 'agent' } : { kind: 'refused' };
    return row.route === row.routed
      ? { kind: 'app', extensionId: row.routed }
      : { kind: 'refused' };
  }

  /**
   * The mini app a subscription was made for, read from its own column, so
   * Settings lists it under that app even when its route row is refused.
   * `undefined` for an agent's own subscription.
   *
   * @param subscriptionId - The subscription.
   */
  routedExtensionOf(subscriptionId: string): string | undefined {
    const row = this.db.$client
      .prepare(
        'SELECT routed_extension_id AS routed FROM connector_event_subscriptions WHERE id = ?'
      )
      .get(subscriptionId) as { routed: string } | undefined;
    return row?.routed ? row.routed : undefined;
  }

  private extensionFor(subscriptionId: string): string | undefined {
    const row = this.db.$client
      .prepare('SELECT extension_id FROM connector_event_app_routes WHERE subscription_id = ?')
      .get(subscriptionId) as { extension_id: string } | undefined;
    return row?.extension_id;
  }

  /**
   * Route each selected subscription to `extensionId`. Run it in the same
   * transaction that selected them. Refuses a subscription whose own column
   * doesn't name `extensionId` (an agent's own, or another app's), and one
   * already routed to another mini app.
   *
   * @throws ConnectorSubscriptionError `destination_unavailable` on either refusal.
   */
  claim(selected: readonly RoutedSelection[], extensionId: string, now: string): void {
    const insert = this.db.$client.prepare(
      'INSERT INTO connector_event_app_routes (subscription_id, extension_id, created_at) VALUES (?, ?, ?)'
    );
    const column = this.db.$client.prepare(
      'SELECT routed_extension_id AS routed FROM connector_event_subscriptions WHERE id = ?'
    );
    for (const item of selected) {
      const own = column.get(item.selection.subscriptionId) as { routed: string } | undefined;
      if (own?.routed !== extensionId)
        throw new ConnectorSubscriptionError('destination_unavailable');
      const current = this.extensionFor(item.selection.subscriptionId);
      if (current === extensionId) continue;
      if (current !== undefined) throw new ConnectorSubscriptionError('destination_unavailable');
      insert.run(item.selection.subscriptionId, extensionId, now);
      const facts = routeFactsOf(this.db, item.selection.subscriptionId);
      // Safe inside the selection's transaction: the audit log writes to this
      // same database connection, so its row joins as a savepoint and rolls back with it.
      if (facts) auditRouteCreated(facts);
    }
  }

  /**
   * End every subscription routed to `extensionId`: each is revoked at a new
   * generation, and every row still waiting for it expires. The route rows
   * stay, so nothing can hand those subscriptions to an agent later.
   *
   * @returns What was revoked, so the caller can tell the hosted side about managed ones.
   */
  endFor(extensionId: string, now: string): EndedAppSubscription[] {
    return this.end('r.extension_id = ?', [extensionId], now, 'event_app_removed', 'uninstalled');
  }

  /**
   * End one routed subscription whose mini app may no longer receive it (its
   * copy changed, its declaration dropped the event, or its read grant went):
   * revoked at a new generation, its waiting rows expired, the route row kept.
   *
   * @param reason - Why, for the audit record.
   * @returns What was revoked: empty when it was already revoked.
   */
  endSubscription(
    subscriptionId: string,
    now: string,
    reason: Exclude<AppRouteEndReason, 'approval_lapsed'>
  ): EndedAppSubscription[] {
    return this.end('r.subscription_id = ?', [subscriptionId], now, 'event_app_lapsed', reason);
  }

  /**
   * End every subscription routed to `extensionId` on `connectionId`, because
   * the person's approval that covered that account lapsed. Getting approval
   * again restores nothing; the owner subscribes again.
   *
   * @returns What was revoked.
   */
  endForLapsedApproval(
    extensionId: string,
    connectionId: string,
    now: string
  ): EndedAppSubscription[] {
    return this.end(
      'r.extension_id = ? AND s.connection_id = ?',
      [extensionId, connectionId],
      now,
      'event_app_lapsed',
      'approval_lapsed'
    );
  }

  private end(
    where:
      'r.extension_id = ?' | 'r.subscription_id = ?' | 'r.extension_id = ? AND s.connection_id = ?',
    keys: string[],
    now: string,
    failureCode: 'event_app_removed' | 'event_app_lapsed',
    reason: AppRouteEndReason
  ): EndedAppSubscription[] {
    return this.db.transaction(() => {
      const live = this.db.$client
        .prepare(
          `SELECT s.id, p.mode, s.connection_id, s.event_type, r.extension_id
           FROM connector_event_app_routes r
           JOIN connector_event_subscriptions s ON s.id = r.subscription_id
           JOIN connections c ON c.id = s.connection_id
           JOIN connector_provider_instances p ON p.id = c.provider_instance_id
           WHERE ${where} AND s.revoked_at IS NULL`
        )
        .all(...keys) as Array<{
        id: string;
        mode: string;
        connection_id: string;
        event_type: string;
        extension_id: string;
      }>;
      const revoke = this.db.$client.prepare(
        `UPDATE connector_event_subscriptions SET enabled = 0, revoked_at = ?, updated_at = ?,
         scope_version = scope_version + 1 WHERE id = ? AND revoked_at IS NULL RETURNING scope_version`
      );
      const ended = live.flatMap((row) => {
        const done = revoke.get(now, now, row.id) as { scope_version: number } | undefined;
        if (done)
          auditRouteEnded(
            {
              subscriptionId: row.id,
              connectionId: row.connection_id,
              eventType: row.event_type,
              extensionId: row.extension_id,
            },
            reason
          );
        return done
          ? [
              {
                subscriptionId: row.id,
                scopeVersion: done.scope_version,
                managed: row.mode === 'managed',
              },
            ]
          : [];
      });
      const waiting = `FROM connector_event_inbox WHERE state IN ('received', 'leased')
        AND subscription_id IN (SELECT r.subscription_id FROM connector_event_app_routes r
        JOIN connector_event_subscriptions s ON s.id = r.subscription_id WHERE ${where})`;
      const rows = this.db.$client
        .prepare(`SELECT id, subscription_id, provider_event_id ${waiting}`)
        .all(...keys) as Array<{
        id: string;
        subscription_id: string;
        provider_event_id: string;
      }>;
      const expire = this.db.$client.prepare(
        `UPDATE connector_event_inbox SET state = 'expired', normalized_payload = '', lease_owner = NULL,
         leased_until = NULL, next_attempt_at = NULL, failure_code = ? WHERE id = ?`
      );
      const receipt = this.db.$client.prepare(
        `INSERT INTO connector_event_receipts (id, inbox_id, subscription_id, provider_event_id, state, recorded_at, failure_code)
         VALUES (?, ?, ?, ?, 'expired', ?, ?)`
      );
      for (const row of rows) {
        expire.run(failureCode, row.id);
        receipt.run(
          randomUUID(),
          row.id,
          row.subscription_id,
          row.provider_event_id,
          now,
          failureCode
        );
      }
      return ended;
    });
  }
}

/** What the removal of a mini app may ask of its routed subscriptions; startup hands it to removal. */
interface AppEventRoutesPort {
  /** End every subscription the mini app receives; returns how many were revoked. */
  endForRemovedApp(extensionId: string): number;
}

/**
 * Build the port startup sets: revoke and expire through the route table, then
 * stage each managed revocation for the existing outbox to send.
 *
 * @param db - The machine store.
 * @param stage - Stage the hosted command for one revoked generation, in the caller's transaction.
 */
export function createAppEventRoutesPort(
  db: Db,
  stage: (subscriptionId: string, scopeVersion: number) => void
): AppEventRoutesPort {
  const routes = new ConnectorEventAppRoutes(db);
  return {
    endForRemovedApp(extensionId) {
      return db.transaction(() => {
        const ended = routes.endFor(extensionId, new Date().toISOString());
        for (const item of ended) if (item.managed) stage(item.subscriptionId, item.scopeVersion);
        return ended.length;
      });
    },
  };
}
