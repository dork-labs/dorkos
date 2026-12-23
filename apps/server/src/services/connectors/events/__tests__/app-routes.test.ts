import { describe, expect, it, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import {
  connections,
  connectorEventInbox,
  connectorEventSubscriptions,
  connectorProviderInstances,
  eq,
} from '@dorkos/db';
import type { ConnectorProvider } from '@dorkos/shared/connector-provider';
import type { ConnectorEventDefinition } from '@dorkos/shared/connector-event-schemas';
import type { ConnectorEventCapability } from '@dorkos/shared/connector-events';
import { ConnectorEventPayloadProtector } from '@dork-labs/connector-providers';
import { ConnectorSubscriptionStore } from '../subscription-store.js';
import { ConnectorSubscriptionService } from '../subscription-service.js';
import { ConnectorEventGrantService } from '../grant-service.js';
import { ConnectorEventInboxStore } from '../../event-inbox-store.js';
import { ConnectorEventDeliveryService } from '../delivery-service.js';
import { ConnectorEventSessionSourceAdapter } from '../session-source-adapter.js';
import { ConnectorEventAppRoutes, createAppEventRoutesPort } from '../app-routes.js';
import { createExtensionConnectionEvents } from '../../../extensions/connections/extension-connection-events.js';

const BASE = '2026-09-07T12:00:00.000Z';
const DORKBOT = 'agent-dorkbot';
const APP = 'pr-lookout';
const owner = { kind: 'local_install', installationId: 'owner' } as const;
const definition: ConnectorEventDefinition = {
  eventType: 'GITHUB_PULL_REQUEST_EVENT',
  displayName: 'Pull request changed',
  toolkit: 'github',
  toolkitVersion: '20260901',
  definitionHash: `sha256:${'b'.repeat(64)}`,
  filterSchema: { type: 'object', additionalProperties: false },
  payloadSchema: { type: 'object' },
  deliveryMode: 'webhook',
  expectedCadenceSeconds: null,
};

async function fixture(route = true) {
  const db = createTestDb();
  db.insert(connectorProviderInstances)
    .values({
      id: 'provider-one',
      type: 'test',
      mode: 'byo',
      displayName: 'Test',
      custody: 'self-host',
      capabilityJson: '{}',
      status: 'available',
      ownerKind: owner.kind,
      ownerId: owner.installationId,
      executionConfigGeneration: 1,
      createdAt: BASE,
      updatedAt: BASE,
    })
    .run();
  db.insert(connections)
    .values({
      id: 'account-one',
      providerInstanceId: 'provider-one',
      externalAccountRef: 'private-account',
      toolkit: 'github',
      label: 'work',
      status: 'active',
      createdAt: BASE,
      updatedAt: BASE,
    })
    .run();
  const subscriptions = new ConnectorSubscriptionStore(db);
  const discovered = subscriptions.discover(
    subscriptions.connection(owner, 'account-one'),
    [definition],
    BASE
  )[0];
  const capability = {
    reconcileTrigger: async () => ({
      status: 'found',
      trigger: {
        providerTriggerRef: 'trigger',
        externalAccountRef: 'private-account',
        enabled: true,
      },
    }),
  } as unknown as ConnectorEventCapability;
  const policy = { authorize: () => true };
  const service = new ConnectorSubscriptionService(
    subscriptions,
    { resolveProviderInstance: () => ({ events: capability }) as ConnectorProvider },
    policy,
    () => BASE
  );
  const managed = { ready: () => true, reconcile: async () => true, stage: vi.fn() };
  const grants = new ConnectorEventGrantService(
    subscriptions,
    service,
    policy,
    managed,
    () => BASE
  );
  const scope = {
    connectionId: 'account-one' as never,
    definitionId: discovered.id,
    agentId: DORKBOT,
    destination: { kind: 'agent' as const, id: DORKBOT },
    filter: {},
  };
  const approval = await grants.approve(
    owner,
    { reviewId: 'owner-review', scopes: [scope], ...(route && { extensionId: APP }) },
    new AbortController().signal
  );
  expect(approval.state).toBe('ready');
  const subscriptionId = approval.selections[0]!.subscriptionId;
  const protector = new ConnectorEventPayloadProtector({
    activeKeyId: 'key',
    keys: new Map([['key', new Uint8Array(32).fill(6)]]),
  });
  const protection = { resolve: async () => protector };
  const inbox = new ConnectorEventInboxStore({ db, bootEpoch: 'boot-one' });
  const enqueue = (eventId: string) => {
    const at = {
      providerInstanceId: 'provider-one',
      subscriptionId,
      providerEventId: eventId,
      expiresAt: '2026-09-14T12:00:00.000Z',
    };
    return inbox.enqueue({
      ...at,
      providerInstanceId: 'provider-one' as never,
      subscriptionVersion: approval.selections[0]!.scopeVersion,
      payloadSchemaVersion: 2,
      payloadProtection: 'encrypted',
      normalizedPayload: protector.protect(
        {
          version: 2,
          title: 'PR 12 changed',
          text: 'Checks passed',
          fields: { 'pull_request.number': 12 },
        },
        at
      ),
      receivedAt: BASE,
    }).id;
  };
  const sessions = new ConnectorEventSessionSourceAdapter(
    subscriptions,
    protection,
    managed,
    { resolve: async () => undefined, bind: async () => {}, current: () => false },
    'boot-one',
    () => BASE
  );
  const prepareTarget = vi.spyOn(sessions, 'prepareTarget');
  const apps = createExtensionConnectionEvents();
  const mayDeliver = vi.fn(() => true);
  let now = BASE;
  const worker = new ConnectorEventDeliveryService({
    subscriptions,
    inbox,
    protection,
    managed,
    sessions,
    acceptance: {} as never,
    rooms: {
      postServiceNotification: () => {
        throw new Error('Unexpected room');
      },
    },
    channels: {
      deliver: async () => {
        throw new Error('Unexpected channel');
      },
    },
    authorize: () => true,
    apps: { events: apps, mayDeliver, stage: managed.stage },
    now: () => now,
  });
  const state = (id: string) =>
    db.select().from(connectorEventInbox).where(eq(connectorEventInbox.id, id)).get()!;
  const later = (ms: number) => {
    now = new Date(Date.parse(BASE) + ms).toISOString();
  };
  return {
    db,
    grants,
    scope,
    subscriptionId,
    inbox,
    sessions,
    prepareTarget,
    apps,
    worker,
    enqueue,
    state,
    later,
    managed,
    mayDeliver,
    subscriptions,
  };
}

const signal = () => new AbortController().signal;

describe('a mini app receives its routed events (§10.3)', () => {
  it('hands the event only to the mini app, with the inbox id as eventId, and marks it delivered', async () => {
    const f = await fixture();
    const handler = vi.fn();
    f.apps.register(APP, handler);
    const id = f.enqueue('event-one');
    await f.worker.recover(signal());
    expect(handler).toHaveBeenCalledWith({
      eventId: id,
      service: 'github',
      eventType: 'GITHUB_PULL_REQUEST_EVENT',
      title: 'PR 12 changed',
      text: 'Checks passed',
      fields: { 'pull_request.number': 12 },
      receivedAt: BASE,
    });
    expect(f.state(id).state).toBe('completed');
    expect(f.prepareTarget).not.toHaveBeenCalled();
  });

  it('keeps the row for a retry when the handler throws, then delivers the same eventId', async () => {
    const f = await fixture();
    const seen: string[] = [];
    let fail = true;
    f.apps.register(APP, (event) => {
      seen.push(event.eventId);
      if (fail) throw new Error('not yet');
    });
    const id = f.enqueue('event-one');
    await f.worker.recover(signal());
    expect(f.state(id)).toMatchObject({
      state: 'received',
      failureCode: 'event_destination_unavailable',
    });
    fail = false;
    f.later(60_000);
    await f.worker.recover(signal());
    expect(f.state(id).state).toBe('completed');
    expect(seen).toEqual([id, id]);
    expect(f.prepareTarget).not.toHaveBeenCalled();
  });

  it('waits for a mini app that is off without spending its attempts, and never falls back to an agent', async () => {
    const f = await fixture();
    const id = f.enqueue('event-one');
    for (let hour = 0; hour < 12; hour++) {
      f.later(hour * 300_000);
      await f.worker.recover(signal());
    }
    expect(f.state(id)).toMatchObject({ state: 'received', failureCode: 'event_app_unavailable' });
    expect(f.state(id).attemptCount).toBeLessThan(8);
    expect(f.prepareTarget).not.toHaveBeenCalled();
    const handler = vi.fn();
    f.apps.register(APP, handler);
    f.later(13 * 300_000);
    await f.worker.recover(signal());
    expect(handler).toHaveBeenCalledOnce();
    expect(f.state(id).state).toBe('completed');
  });

  it('the session source refuses a routed subscription when called directly', async () => {
    const f = await fixture();
    const id = f.enqueue('event-one');
    const row = f.inbox.claimNext('lease-one', BASE, '2026-09-07T12:01:00.000Z')!;
    expect(row.id).toBe(id);
    await expect(
      f.sessions.prepareTarget({
        kind: 'connector_event',
        inboxId: id,
        sourceGeneration: String(row.subscriptionVersion),
        leaseOwner: 'lease-one',
      })
    ).rejects.toMatchObject({ code: 'event_authority_changed' });
  });

  it('gives the mini app its own row when DorkBot already receives the same update', async () => {
    const f = await fixture(false);
    const routed = await f.grants.approve(
      owner,
      { reviewId: 'second-review', scopes: [f.scope], extensionId: APP },
      signal()
    );
    const routedId = routed.selections[0]!.subscriptionId;
    expect(routedId).not.toBe(f.subscriptionId);
    const routes = new ConnectorEventAppRoutes(f.db);
    expect(routes.routeOf(f.subscriptionId)).toEqual({ kind: 'agent' });
    expect(routes.routeOf(routedId)).toEqual({ kind: 'app', extensionId: APP });
    // DorkBot's own subscription is untouched and still receives the update.
    expect(f.subscriptions.active(f.subscriptionId)).toBeDefined();
    f.enqueue('event-one');
    await f.worker.recover(signal());
    expect(f.prepareTarget).toHaveBeenCalledOnce();
  });

  it('never lets an agent’s request for the same DorkBot update use the routed row', async () => {
    const f = await fixture();
    expect(f.subscriptions.liveMatch(owner, f.scope)).toBeUndefined();
    expect(f.subscriptions.liveMatch(owner, f.scope, APP)?.subscriptionId).toBe(f.subscriptionId);
    const own = await f.grants.approve(
      owner,
      { reviewId: 'dorkbot-review', scopes: [f.scope] },
      signal()
    );
    expect(own.selections[0]!.subscriptionId).not.toBe(f.subscriptionId);
    expect(new ConnectorEventAppRoutes(f.db).routeOf(f.subscriptionId)).toEqual({
      kind: 'app',
      extensionId: APP,
    });
  });

  it('gives a second mini app its own row instead of retargeting the first', async () => {
    const f = await fixture();
    const second = await f.grants.approve(
      owner,
      { reviewId: 'other-review', scopes: [f.scope], extensionId: 'issue-lookout' },
      signal()
    );
    const secondId = second.selections[0]!.subscriptionId;
    expect(secondId).not.toBe(f.subscriptionId);
    const routes = new ConnectorEventAppRoutes(f.db);
    expect(routes.routeOf(f.subscriptionId)).toEqual({ kind: 'app', extensionId: APP });
    expect(routes.routeOf(secondId)).toEqual({ kind: 'app', extensionId: 'issue-lookout' });
  });

  it('refuses an event whose route row went missing under a live routed subscription', async () => {
    const f = await fixture();
    const handler = vi.fn();
    f.apps.register(APP, handler);
    f.db.$client
      .prepare('DELETE FROM connector_event_app_routes WHERE subscription_id = ?')
      .run(f.subscriptionId);
    const id = f.enqueue('event-one');
    await f.worker.recover(signal());
    expect(f.state(id).failureCode).toBe('event_authority_changed');
    expect(handler).not.toHaveBeenCalled();
    expect(f.prepareTarget).not.toHaveBeenCalled();
  });

  it('revokes the subscription when the copy may no longer receive, and delivers nothing', async () => {
    const f = await fixture();
    const handler = vi.fn();
    f.apps.register(APP, handler);
    f.mayDeliver.mockReturnValue(false);
    const id = f.enqueue('event-one');
    await f.worker.recover(signal());
    expect(f.mayDeliver).toHaveBeenCalledWith({
      extensionId: APP,
      connectionId: 'account-one',
      service: 'github',
      eventType: 'GITHUB_PULL_REQUEST_EVENT',
    });
    expect(handler).not.toHaveBeenCalled();
    expect(f.prepareTarget).not.toHaveBeenCalled();
    expect(f.state(id)).toMatchObject({ state: 'expired', failureCode: 'event_app_lapsed' });
    expect(f.subscriptions.active(f.subscriptionId)).toBeUndefined();
  });

  it('drops a delivery whose copy changed while the handler ran', async () => {
    const f = await fixture();
    f.apps.register(APP, () => {
      f.mayDeliver.mockReturnValue(false);
    });
    const id = f.enqueue('event-one');
    await f.worker.recover(signal());
    expect(f.state(id).state).not.toBe('completed');
  });

  it('ends a removed mini app’s subscriptions as revoked and expires what waits', async () => {
    const f = await fixture();
    const id = f.enqueue('event-one');
    expect(createAppEventRoutesPort(f.db, f.managed.stage).endForRemovedApp(APP)).toBe(1);
    const subscription = f.db
      .select()
      .from(connectorEventSubscriptions)
      .where(eq(connectorEventSubscriptions.id, f.subscriptionId))
      .get()!;
    expect(subscription).toMatchObject({ enabled: false, revokedAt: expect.any(String) });
    expect(f.state(id)).toMatchObject({ state: 'expired', normalizedPayload: '' });
    expect(f.managed.stage).not.toHaveBeenCalled();
    expect(await f.worker.recover(signal())).toBe(0);
  });
});
