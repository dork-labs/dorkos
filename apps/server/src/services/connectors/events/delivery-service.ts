/** Bounded event routing through existing rooms, Relay and private-session acceptance. */
import { randomUUID } from 'node:crypto';
import { stableStringify } from '@dorkos/shared/capabilities';
import type { ConnectorEventContent } from '@dorkos/shared/connector-event-schemas';
import type { DbTransaction } from '@dorkos/db';
import type { RoomEntry } from '@dorkos/shared/room-schemas';
import type { ConnectorOwnerAuthority } from '../../core/connections-lease/index.js';
import type { ConnectorEventInboxStore, LeasedConnectorEvent } from '../event-inbox-store.js';
import type { PrivateSessionMessageAcceptanceService } from '../../conversations/private-messages/acceptance.js';
import type { ConnectorEventProtectionPort } from './ingress-service.js';
import type { ActiveEventSubscription, ConnectorSubscriptionStore } from './subscription-store.js';
import type { ManagedEventConsentAuthority } from './grant-port.js';
import type { ConnectorEventSessionSourceAdapter } from './session-source-adapter.js';
import type { ExtensionConnectionEvents } from '../../extensions/connections/extension-connection-events.js';
import { ConnectorEventAppRoutes } from './app-routes.js';
import {
  AppEventNotDeliveredError,
  appNotThere,
  deliverToApp,
  type AppEventDelivery,
  type DeliveryRefusal,
} from './app-delivery.js';

/** No mini app receives: a routed event is kept for a later delivery. */
const NO_APPS: Pick<ExtensionConnectionEvents, 'deliver'> = { deliver: async () => 'no_handler' };

/**
 * The most events for mini apps one pass hands over. They go after every other
 * row, so a slow mini app never holds up an agent's chat, and each is bounded.
 */
const ROUTED_PER_PASS = 5;

/** Fixed room destination boundary; callbacks run in RoomStore's append transaction. */
export interface ConnectorEventRoomDestination {
  postServiceNotification(
    roomId: string,
    entryId: string,
    text: string,
    within: (tx: DbTransaction) => void,
    bind: (tx: DbTransaction, seq: number) => void
  ): RoomEntry;
}

/** Fixed native messaging boundary, with exact source authority checked at the last effect. */
export interface ConnectorEventChannelDestination {
  deliver(
    scope: ActiveEventSubscription,
    content: ConnectorEventContent,
    authorizeDispatch: () => boolean
  ): Promise<{ state: 'delivered'; receiptId: string } | { state: 'refused' | 'outcome_unknown' }>;
}

/** Production routing dependencies share one database, one inbox and one acceptance coordinator. */
export interface ConnectorEventDeliveryOptions {
  subscriptions: ConnectorSubscriptionStore;
  inbox: ConnectorEventInboxStore;
  protection: ConnectorEventProtectionPort;
  managed: ManagedEventConsentAuthority;
  sessions: ConnectorEventSessionSourceAdapter;
  acceptance: PrivateSessionMessageAcceptanceService;
  rooms: ConnectorEventRoomDestination;
  channels: ConnectorEventChannelDestination;
  /** Current owner/agent/destination permission; synchronous for the final transaction. */
  authorize(owner: ConnectorOwnerAuthority, scope: ActiveEventSubscription): boolean;
  /** Where routed events meet their mini app (the server wires its one registry). Left out, a routed event waits as for a mini app that is off. */
  apps?: AppEventDelivery;
  now?: () => string;
}

/** Existing maintenance calls this bounded worker; it creates no timers or parallel queue. */
export class ConnectorEventDeliveryService {
  private running: Promise<number> | undefined;
  private readonly now: () => string;
  private readonly appRoutes: ConnectorEventAppRoutes;
  constructor(private readonly options: ConnectorEventDeliveryOptions) {
    this.now = options.now ?? (() => new Date().toISOString());
    this.appRoutes = new ConnectorEventAppRoutes(options.subscriptions.db);
  }

  /** Reconcile up to one bounded page, sharing concurrent maintenance calls. */
  recover(signal: AbortSignal, limit = 25): Promise<number> {
    if (this.running) return this.running;
    this.running = this.recoverOnce(signal, Math.min(100, Math.max(1, limit))).finally(() => {
      this.running = undefined;
    });
    return this.running;
  }

  private async recoverOnce(signal: AbortSignal, limit: number): Promise<number> {
    this.options.sessions.sweepPreparations(this.now());
    // Agents', rooms' and channels' rows first; then a few for mini apps in
    // what is left of the page. A routed row waits for a pass that isn't full.
    const unrouted = await this.drain(signal, limit, 'unrouted');
    return (
      unrouted + (await this.drain(signal, Math.min(ROUTED_PER_PASS, limit - unrouted), 'routed'))
    );
  }

  /** Deliver up to `limit` rows of one kind, one at a time, until the pass aborts. */
  private async drain(
    signal: AbortSignal,
    limit: number,
    only: 'routed' | 'unrouted'
  ): Promise<number> {
    let count = 0;
    for (; count < limit && !signal.aborted; count++) {
      const now = this.now();
      const row = this.options.inbox.claimNext(
        randomUUID(),
        now,
        new Date(Date.parse(now) + 60_000).toISOString(),
        only
      );
      if (!row) break;
      try {
        await this.deliver(row, signal);
      } catch (error) {
        // Once marked dispatched, fail quarantines instead of retrying an
        // uncertain external effect. Before dispatch this is a bounded retry.
        // A mini app that is off or not listed yet is tried again at the
        // longest step; one that was too slow takes the bounded retry.
        const off = error instanceof AppEventNotDeliveredError;
        this.options.inbox.fail(
          row.id,
          row.leaseOwner,
          this.now(),
          off ? 'event_app_unavailable' : 'event_destination_unavailable',
          new Date(
            Date.parse(this.now()) +
              (off ? 300_000 : Math.min(300_000, 1_000 * 2 ** Math.min(row.attemptCount, 8)))
          ).toISOString()
        );
      }
    }
    return count;
  }

  private async deliver(row: LeasedConnectorEvent, signal: AbortSignal): Promise<void> {
    const scope = this.current(row);
    if (!scope) {
      this.options.inbox.fail(row.id, row.leaseOwner, this.now(), 'event_authority_changed');
      return;
    }
    // A routed subscription goes only to its mini app, never an agent's chat (§10.3).
    // Routed is the subscription's own immutable column; a routed one whose
    // route row is missing or disagrees is refused, never sent to an agent.
    const route = this.appRoutes.routeOf(row.subscriptionId);
    if (route.kind === 'refused') {
      this.options.inbox.fail(row.id, row.leaseOwner, this.now(), 'event_authority_changed');
      return;
    }
    if (route.kind === 'app') return this.deliverRouted(row, scope, route.extensionId, signal);
    if (scope.destinationKind === 'agent') {
      const ref = {
        kind: 'connector_event' as const,
        inboxId: row.id,
        sourceGeneration: String(row.subscriptionVersion),
        leaseOwner: row.leaseOwner,
      };
      await this.options.sessions.prepareTarget(ref);
      if (signal.aborted) return;
      // Its run and start are saved with the receipt; the turn port hands it over (T11b).
      this.options.sessions.acceptPrepared(this.options.acceptance, ref);
      return;
    }
    const protector = await this.options.protection.resolve(row.providerInstanceId);
    if (!protector || row.payloadProtection !== 'encrypted')
      throw new Error('Event content unavailable.');
    const content = protector.reveal(row.normalizedPayload, row, Date.parse(this.now()));
    const expected = stableStringify(scope);
    const authorize = () => !signal.aborted && stableStringify(this.current(row)) === expected;
    if (!authorize()) {
      this.options.inbox.fail(row.id, row.leaseOwner, this.now(), 'event_authority_changed');
      return;
    }
    if (scope.destinationKind === 'room') {
      const entryId = row.id;
      this.options.rooms.postServiceNotification(
        scope.destinationId,
        entryId,
        `${content.title}\n\n${content.text}`,
        () => {
          if (
            !authorize() ||
            !this.options.inbox.markDispatched(row.id, row.leaseOwner, this.now())
          )
            throw new Error('Event authority changed.');
        },
        () => {
          if (
            !this.options.inbox.complete(
              row.id,
              row.leaseOwner,
              this.now(),
              `room:${scope.destinationId}:${entryId}`
            )
          )
            throw new Error('Event receipt unavailable.');
        }
      );
      return;
    }
    const result = await this.options.channels.deliver(scope, content, () => {
      if (!authorize()) return false;
      const state = this.options.subscriptions.db.$client
        .prepare('SELECT state FROM connector_event_inbox WHERE id = ?')
        .get(row.id) as { state: string };
      return (
        state.state === 'dispatched' ||
        this.options.inbox.markDispatched(row.id, row.leaseOwner, this.now())
      );
    });
    if (result.state === 'delivered') {
      if (!this.options.inbox.complete(row.id, row.leaseOwner, this.now(), result.receiptId))
        this.options.inbox.quarantine(row.id, this.now());
    } else if (result.state === 'outcome_unknown')
      this.options.inbox.quarantine(row.id, this.now());
    else this.options.inbox.fail(row.id, row.leaseOwner, this.now(), 'event_destination_refused');
  }

  private async deliverRouted(
    row: LeasedConnectorEvent,
    scope: ActiveEventSubscription,
    extensionId: string,
    signal: AbortSignal
  ): Promise<void> {
    const protector = await this.options.protection.resolve(row.providerInstanceId);
    if (!protector || row.payloadProtection !== 'encrypted')
      throw new Error('Event content unavailable.');
    const content = protector.reveal(row.normalizedPayload, row, Date.parse(this.now()));
    const expected = stableStringify(scope);
    const apps = this.options.apps;
    const check = {
      extensionId,
      connectionId: scope.id,
      service: scope.toolkit,
      eventType: scope.definition.eventType,
    };
    // The copy as it is now, not just its id (§10.3): checked here and again
    // after the handler resolves, inside the same final authority check.
    const refusal = () => apps?.whyRefused(check) ?? null;
    const authorize = () =>
      !signal.aborted && stableStringify(this.current(row)) === expected && refusal() === null;
    const refused = refusal();
    // No copy in the extension list yet (its first scan, or a failed start) is
    // not an uninstall: the event waits. Removal ends routes through its port.
    if (refused === 'not_ready') throw appNotThere(this.options.subscriptions.db, row, 'not_ready');
    if (refused) return this.lapse(row.subscriptionId, refused);
    if (!authorize()) {
      this.options.inbox.fail(row.id, row.leaseOwner, this.now(), 'event_authority_changed');
      return;
    }
    await deliverToApp({
      row,
      scope,
      extensionId,
      content,
      inbox: this.options.inbox,
      db: this.options.subscriptions.db,
      apps: apps?.events ?? NO_APPS,
      authorize,
      signal,
      now: this.now,
    });
  }

  /** A mini app that may no longer receive loses the subscription: revoked locally and on the hosted side. */
  private lapse(subscriptionId: string, reason: DeliveryRefusal): void {
    const db = this.options.subscriptions.db;
    db.transaction(() => {
      for (const ended of this.appRoutes.endSubscription(subscriptionId, this.now(), reason))
        if (ended.managed) this.options.apps?.stage(ended.subscriptionId, ended.scopeVersion);
    });
  }

  private current(row: LeasedConnectorEvent): ActiveEventSubscription | undefined {
    const current = this.options.subscriptions.db.$client
      .prepare(
        `SELECT state, normalized_payload FROM connector_event_inbox
      WHERE id = ? AND subscription_version = ? AND lease_owner = ? AND lease_boot_epoch = ? AND leased_until > ? AND expires_at > ?`
      )
      .get(
        row.id,
        row.subscriptionVersion,
        row.leaseOwner,
        this.options.inbox.bootEpoch,
        this.now(),
        this.now()
      ) as { state: string; normalized_payload: string } | undefined;
    if (
      !current ||
      !['leased', 'dispatched'].includes(current.state) ||
      current.normalized_payload !== row.normalizedPayload
    )
      return undefined;
    const scope = this.options.subscriptions.active(row.subscriptionId, row.subscriptionVersion);
    if (
      !scope ||
      scope.providerInstanceId !== row.providerInstanceId ||
      !this.options.authorize(this.options.subscriptions.owner(scope), scope) ||
      (scope.mode === 'managed' &&
        !this.options.managed.ready(scope.subscriptionId, scope.subscriptionVersion))
    )
      return undefined;
    return scope;
  }
}
