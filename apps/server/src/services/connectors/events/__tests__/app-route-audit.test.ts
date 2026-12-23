/**
 * Every move of a subscription routed to a mini app leaves one audit record
 * (§10.3): routed, each automatic end with its reason, and the owner's delete.
 * An approval that lapses ends that account's routes at once. Real SQLite.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  auditEvents,
  connections,
  connectorEventSubscriptions,
  eq,
  like,
  type Db,
} from '@dorkos/db';
import { AuditLog } from '../../../record/audit/audit-log.js';
import { AccountIds } from '../../../record/audit/account-ids.js';
import { initAuditTrail, recordAudit, resetAuditTrail } from '../../../record/audit/audit-trail.js';
import { ExtensionConnectionApprovalStore } from '../../extensions/extension-connection-approvals.js';
import type { LiveExtensionInstall } from '../../extensions/live-extension-install.js';
import { createAppEventRoutesPort } from '../app-routes.js';
import { setAppRouteAudit } from '../app-route-audit.js';
import type { DeliveryRefusal } from '../app-delivery.js';
import { ConnectionStore } from '../../connection-store.js';
import type { ConnectionId } from '@dorkos/shared/connector-schemas';
import { APP, BASE, DORKBOT, fixture, owner, signal } from './app-routes.fixture.js';

const INSTALL: LiveExtensionInstall = {
  extensionId: APP,
  scope: 'global',
  realPath: '/made-up/extensions/pr-lookout',
  origin: 'core',
  liveFilesDigest: `sha256:${'c'.repeat(64)}`,
  version: '1.0.0',
  declarations: [{ service: 'github', access: 'read', operations: [] }],
  isolated: () => false,
};

/** Write the route records into `db`'s own audit log. */
function auditInto(db: Db): void {
  initAuditTrail({
    log: new AuditLog(db),
    accounts: new AccountIds({ db, installId: 'northwind-install', readOwnerAccount: () => null }),
  });
  setAppRouteAudit(recordAudit);
}

/** The route records, oldest first. */
function routeRecords(db: Db) {
  return db
    .select()
    .from(auditEvents)
    .where(like(auditEvents.action, 'connectors.event_route_%'))
    .orderBy(auditEvents.seq)
    .all();
}

/** The facts every record names, as stored. */
function facts(subscriptionId: string, connectionId = 'account-one') {
  return {
    targetType: 'connection-event-subscription',
    targetId: subscriptionId,
    outcome: 'ok',
    // Stored as canonical JSON: keys sorted.
    change: JSON.stringify([
      { after: connectionId, field: 'connection' },
      { after: 'GITHUB_PULL_REQUEST_EVENT', field: 'eventType' },
      { after: APP, field: 'extension' },
    ]),
  };
}

function revoked(db: Db, subscriptionId: string): boolean {
  const row = db
    .select({ revokedAt: connectorEventSubscriptions.revokedAt })
    .from(connectorEventSubscriptions)
    .where(eq(connectorEventSubscriptions.id, subscriptionId))
    .get();
  return row?.revokedAt !== null;
}

afterEach(() => resetAuditTrail());

describe('audit records for routed subscriptions', () => {
  it('records routing a subscription to a mini app, once, even when the owner asks again', async () => {
    const f = await fixture(false);
    auditInto(f.db);
    const review = { reviewId: 'routed-review', scopes: [f.scope], extensionId: APP };
    const routed = await f.grants.approve(owner, review, signal());
    await f.grants.approve(owner, review, signal());
    const id = routed.selections[0]!.subscriptionId;
    expect(routeRecords(f.db)).toMatchObject([
      { action: 'connectors.event_route_created', operation: 'create', ...facts(id) },
    ]);
  });

  it('records the end of a removed mini app’s subscription as uninstalled', async () => {
    const f = await fixture();
    auditInto(f.db);
    createAppEventRoutesPort(f.db, f.managed.stage).endForRemovedApp(APP);
    expect(routeRecords(f.db)).toMatchObject([
      { action: 'connectors.event_route_ended', reason: 'uninstalled', ...facts(f.subscriptionId) },
    ]);
  });

  it.each<DeliveryRefusal>(['grant_removed', 'copy_changed', 'type_undeclared'])(
    'records a delivery-time end with its reason (%s), and never the event’s text',
    async (reason) => {
      const f = await fixture();
      auditInto(f.db);
      f.whyRefused.mockReturnValue(reason);
      f.enqueue('event-one');
      await f.worker.recover(signal());
      const records = routeRecords(f.db);
      expect(records).toMatchObject([
        { action: 'connectors.event_route_ended', reason, ...facts(f.subscriptionId) },
      ]);
      expect(JSON.stringify(records)).not.toMatch(/PR 12 changed|Checks passed/);
    }
  );

  it('keeps the event, the route and the audit trail as they were while the mini app is not listed yet', async () => {
    const f = await fixture();
    auditInto(f.db);
    const handler = vi.fn();
    f.apps.register(APP, handler);
    f.whyRefused.mockReturnValue('not_ready');
    const id = f.enqueue('event-one');
    await f.worker.recover(signal());
    expect(handler).not.toHaveBeenCalled();
    expect(f.state(id)).toMatchObject({
      state: 'received',
      failureCode: 'event_app_unavailable',
      attemptCount: 0,
    });
    expect(revoked(f.db, f.subscriptionId)).toBe(false);
    expect(routeRecords(f.db)).toEqual([]);
    f.whyRefused.mockReturnValue(null);
    f.later(300_000);
    await f.worker.recover(signal());
    expect(handler).toHaveBeenCalledOnce();
    expect(f.state(id).state).toBe('completed');
  });

  it('records the owner’s delete of a routed subscription', async () => {
    const f = await fixture();
    auditInto(f.db);
    await f.service.remove(owner, f.subscriptionId, signal());
    expect(routeRecords(f.db)).toMatchObject([
      { action: 'connectors.event_route_removed', operation: 'remove', ...facts(f.subscriptionId) },
    ]);
  });
});

describe('the connection side records the routes it ends', () => {
  const account = 'account-one' as ConnectionId;
  const connectionStore = (db: Db) =>
    new ConnectionStore({ db, runMigration: () => ({ status: 'ready', migrated: false }) });

  it('records a disconnected account’s routes as connection_removed', async () => {
    const f = await fixture();
    auditInto(f.db);
    connectionStore(f.db).revokeConnection(account);
    expect(revoked(f.db, f.subscriptionId)).toBe(true);
    expect(routeRecords(f.db)).toMatchObject([
      {
        action: 'connectors.event_route_ended',
        reason: 'connection_removed',
        ...facts(f.subscriptionId),
      },
    ]);
  });

  it('records the routes DorkBot’s narrowed access ends as grant_removed, once', async () => {
    const f = await fixture();
    auditInto(f.db);
    connectionStore(f.db).removeAgentConnectionAccess(DORKBOT, account);
    connectionStore(f.db).removeAgentConnectionAccess(DORKBOT, account);
    expect(revoked(f.db, f.subscriptionId)).toBe(true);
    expect(routeRecords(f.db)).toMatchObject([
      {
        action: 'connectors.event_route_ended',
        reason: 'grant_removed',
        ...facts(f.subscriptionId),
      },
    ]);
  });

  it('records the routes a retired event definition ends as definition_changed', async () => {
    const f = await fixture();
    auditInto(f.db);
    const changed = {
      eventType: 'GITHUB_PULL_REQUEST_EVENT',
      displayName: 'Pull request changed',
      toolkit: 'github',
      toolkitVersion: '20261001',
      definitionHash: `sha256:${'e'.repeat(64)}`,
      filterSchema: { type: 'object', additionalProperties: false },
      payloadSchema: { type: 'object' },
      deliveryMode: 'webhook',
      expectedCadenceSeconds: null,
    } as const;
    f.subscriptions.discover(f.subscriptions.connection(owner, 'account-one'), [changed], BASE);
    expect(revoked(f.db, f.subscriptionId)).toBe(true);
    expect(routeRecords(f.db)).toMatchObject([
      { reason: 'definition_changed', ...facts(f.subscriptionId) },
    ]);
  });
});

describe('an approval that lapses ends its routes at once', () => {
  it('ends the account’s routes when the person takes the approval back, and a new one restores none', async () => {
    const f = await fixture();
    auditInto(f.db);
    const approvals = new ExtensionConnectionApprovalStore(f.db, () => new Date(BASE));
    const { approvalId } = approvals.approve({
      install: INSTALL,
      service: 'github',
      connectionId: 'account-one',
      approvedBy: 'owner',
    });
    expect(revoked(f.db, f.subscriptionId)).toBe(false);
    approvals.revokeApproval(approvalId);
    expect(revoked(f.db, f.subscriptionId)).toBe(true);
    approvals.approve({
      install: INSTALL,
      service: 'github',
      connectionId: 'account-one',
      approvedBy: 'owner',
    });
    expect(revoked(f.db, f.subscriptionId)).toBe(true);
    expect(routeRecords(f.db)).toMatchObject([
      {
        action: 'connectors.event_route_ended',
        reason: 'approval_lapsed',
        ...facts(f.subscriptionId),
      },
    ]);
  });

  it('ends the old account’s routes when the approval moves to another account', async () => {
    const f = await fixture();
    auditInto(f.db);
    f.db
      .insert(connections)
      .values({
        id: 'account-two',
        providerInstanceId: 'provider-one',
        externalAccountRef: 'other-private-account',
        toolkit: 'github',
        label: 'side',
        status: 'active',
        createdAt: BASE,
        updatedAt: BASE,
      })
      .run();
    const approvals = new ExtensionConnectionApprovalStore(f.db, () => new Date(BASE));
    const approve = (connectionId: string, install = INSTALL) =>
      approvals.approve({ install, service: 'github', connectionId, approvedBy: 'owner' });
    approve('account-one');
    // The same files on the same account again keeps its routes.
    approve('account-one');
    expect(revoked(f.db, f.subscriptionId)).toBe(false);
    approve('account-two');
    expect(revoked(f.db, f.subscriptionId)).toBe(true);
    expect(routeRecords(f.db)).toMatchObject([
      {
        action: 'connectors.event_route_ended',
        reason: 'approval_lapsed',
        ...facts(f.subscriptionId),
      },
    ]);
  });

  it('ends the routes when a changed copy is approved again on the same account', async () => {
    const f = await fixture();
    auditInto(f.db);
    const approvals = new ExtensionConnectionApprovalStore(f.db, () => new Date(BASE));
    const approve = (install: LiveExtensionInstall) =>
      approvals.approve({
        install,
        service: 'github',
        connectionId: 'account-one',
        approvedBy: 'owner',
      });
    approve(INSTALL);
    approve({ ...INSTALL, liveFilesDigest: `sha256:${'d'.repeat(64)}` });
    expect(revoked(f.db, f.subscriptionId)).toBe(true);
    expect(routeRecords(f.db)).toMatchObject([{ reason: 'approval_lapsed' }]);
  });
});
