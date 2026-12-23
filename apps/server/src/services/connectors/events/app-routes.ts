/**
 * The install's own table that sends a subscription's events to a mini app
 * instead of an agent (spec `one-wake-and-watchers` §10.3). The hosted side
 * sees such a subscription as an ordinary one for the owner's DorkBot; only
 * this table, read and written from `services/connectors/events/` alone, knows
 * a mini app receives it.
 *
 * - A route row is never moved to another mini app and never taken off a
 *   subscription, so a routed subscription can't fall back into DorkBot's chat.
 * - The delivery worker and the session source both read it, and both refuse
 *   to hand a routed subscription to an agent's chat.
 *
 * @module services/connectors/events/app-routes
 */
import { randomUUID } from 'node:crypto';
import type { Db } from '@dorkos/db';
import { ConnectorSubscriptionError } from './subscription-store.js';

/** One subscription a review selected, as {@link ConnectorEventAppRoutes.claim} reads it. */
interface RoutedSelection {
  selection: { subscriptionId: string };
  /** A live subscription the review used as it was. */
  adopted?: true;
  /** The row as it was before the review took it over. */
  prior?: unknown;
}

/** A subscription a removed mini app held, now revoked at `scopeVersion`. */
interface EndedAppSubscription {
  subscriptionId: string;
  scopeVersion: number;
  /** Whether the hosted side must be told: a managed connection's subscription. */
  managed: boolean;
}

/** Read and write the route rows. Every method is synchronous, so it joins the caller's transaction. */
export class ConnectorEventAppRoutes {
  constructor(private readonly db: Db) {}

  /** The mini app a subscription's events go to, or `undefined` for an ordinary subscription. */
  extensionFor(subscriptionId: string): string | undefined {
    const row = this.db.$client
      .prepare('SELECT extension_id FROM connector_event_app_routes WHERE subscription_id = ?')
      .get(subscriptionId) as { extension_id: string } | undefined;
    return row?.extension_id;
  }

  /**
   * Route each selected subscription to `extensionId`. Run it in the same
   * transaction that selected them. Refuses a subscription already routed to
   * another mini app, and one that existed before as an agent's own (it would
   * move that agent's events into the mini app).
   *
   * @throws ConnectorSubscriptionError `destination_unavailable` on either refusal.
   */
  claim(selected: readonly RoutedSelection[], extensionId: string, now: string): void {
    const insert = this.db.$client.prepare(
      'INSERT INTO connector_event_app_routes (subscription_id, extension_id, created_at) VALUES (?, ?, ?)'
    );
    for (const item of selected) {
      const current = this.extensionFor(item.selection.subscriptionId);
      if (current === extensionId) continue;
      if (current !== undefined || item.adopted || item.prior !== undefined)
        throw new ConnectorSubscriptionError('destination_unavailable');
      insert.run(item.selection.subscriptionId, extensionId, now);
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
    return this.db.transaction(() => {
      const live = this.db.$client
        .prepare(
          `SELECT s.id, p.mode FROM connector_event_app_routes r
           JOIN connector_event_subscriptions s ON s.id = r.subscription_id
           JOIN connections c ON c.id = s.connection_id
           JOIN connector_provider_instances p ON p.id = c.provider_instance_id
           WHERE r.extension_id = ? AND s.revoked_at IS NULL`
        )
        .all(extensionId) as Array<{ id: string; mode: string }>;
      const revoke = this.db.$client.prepare(
        `UPDATE connector_event_subscriptions SET enabled = 0, revoked_at = ?, updated_at = ?,
         scope_version = scope_version + 1 WHERE id = ? AND revoked_at IS NULL RETURNING scope_version`
      );
      const ended = live.flatMap((row) => {
        const done = revoke.get(now, now, row.id) as { scope_version: number } | undefined;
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
        AND subscription_id IN (SELECT subscription_id FROM connector_event_app_routes WHERE extension_id = ?)`;
      const rows = this.db.$client
        .prepare(`SELECT id, subscription_id, provider_event_id ${waiting}`)
        .all(extensionId) as Array<{
        id: string;
        subscription_id: string;
        provider_event_id: string;
      }>;
      const expire = this.db.$client.prepare(
        `UPDATE connector_event_inbox SET state = 'expired', normalized_payload = '', lease_owner = NULL,
         leased_until = NULL, next_attempt_at = NULL, failure_code = 'event_app_removed' WHERE id = ?`
      );
      const receipt = this.db.$client.prepare(
        `INSERT INTO connector_event_receipts (id, inbox_id, subscription_id, provider_event_id, state, recorded_at, failure_code)
         VALUES (?, ?, ?, ?, 'expired', ?, 'event_app_removed')`
      );
      for (const row of rows) {
        expire.run(row.id);
        receipt.run(randomUUID(), row.id, row.subscription_id, row.provider_event_id, now);
      }
      return ended;
    });
  }
}

/** What the removal of a mini app may ask of its routed subscriptions. */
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

let appEventRoutes: AppEventRoutesPort | undefined;

/**
 * Put the server's port in, once, at startup.
 *
 * @throws Error when a port is already set.
 */
export function setAppEventRoutes(port: AppEventRoutesPort): void {
  if (appEventRoutes) throw new Error('The app event routes port is already set.');
  appEventRoutes = port;
}

/** The server's port, or `undefined` before startup set it (there is nothing to end then). */
export function getAppEventRoutes(): AppEventRoutesPort | undefined {
  return appEventRoutes;
}
