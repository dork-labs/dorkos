/** A routed subscription on a real SQLite store, with its delivery worker (§10.3). */
import { expect, vi, type Mock, type MockInstance } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import {
  connections,
  connectorEventInbox,
  connectorProviderInstances,
  eq,
  type Db,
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
import type { DeliveryRefusal } from '../app-delivery.js';
import {
  createExtensionConnectionEvents,
  type ExtensionConnectionEvents,
} from '../../../extensions/connections/extension-connection-events.js';

type Approval = Awaited<ReturnType<ConnectorEventGrantService['approve']>>;
type Scope = Parameters<ConnectorEventGrantService['approve']>[1]['scopes'][number];
type AnyFn = (...args: never[]) => unknown;
type Stage = (subscriptionId: string, scopeVersion: number) => void;

/** What {@link fixture} hands a test. */
export interface RoutesFixture {
  db: Db;
  grants: ConnectorEventGrantService;
  scope: Scope;
  subscriptionId: string;
  inbox: ConnectorEventInboxStore;
  sessions: ConnectorEventSessionSourceAdapter;
  prepareTarget: MockInstance<AnyFn>;
  apps: ExtensionConnectionEvents;
  worker: ConnectorEventDeliveryService;
  enqueue: (eventId: string, to?: Approval['selections'][number]) => string;
  state: (id: string) => typeof connectorEventInbox.$inferSelect;
  later: (ms: number) => void;
  managed: { ready: () => boolean; reconcile: () => Promise<boolean>; stage: Mock<Stage> };
  whyRefused: Mock<() => DeliveryRefusal | 'not_ready' | null>;
  subscriptions: ConnectorSubscriptionStore;
  service: ConnectorSubscriptionService;
}

export const BASE = '2026-09-07T12:00:00.000Z';
export const DORKBOT = 'agent-dorkbot';
export const APP = 'pr-lookout';
export const owner = { kind: 'local_install', installationId: 'owner' } as const;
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

/** Build the store, one subscription (routed to {@link APP} unless `route` is false) and the worker. */
export async function fixture(route = true): Promise<RoutesFixture> {
  const db: Db = createTestDb();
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
  const stage: Mock<Stage> = vi.fn();
  const managed = { ready: () => true, reconcile: async () => true, stage };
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
  /** Queue one event for the fixture's subscription, or for `to`. */
  const enqueue = (eventId: string, to = approval.selections[0]!) => {
    const at = {
      providerInstanceId: 'provider-one',
      subscriptionId: to.subscriptionId,
      providerEventId: eventId,
      expiresAt: '2026-09-14T12:00:00.000Z',
    };
    return inbox.enqueue({
      ...at,
      providerInstanceId: 'provider-one' as never,
      subscriptionVersion: to.scopeVersion,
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
  const prepareTarget = vi.spyOn(sessions, 'prepareTarget') as unknown as MockInstance<AnyFn>;
  const apps = createExtensionConnectionEvents();
  const whyRefused: Mock<() => DeliveryRefusal | 'not_ready' | null> = vi.fn(() => null);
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
    apps: { events: apps, whyRefused, stage: managed.stage },
    now: () => now,
  });
  const state = (id: string): typeof connectorEventInbox.$inferSelect =>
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
    whyRefused,
    subscriptions,
    service,
  };
}

/** A signal nobody aborts. */
export const signal = () => new AbortController().signal;
