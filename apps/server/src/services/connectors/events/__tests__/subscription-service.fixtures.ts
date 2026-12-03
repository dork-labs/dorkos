/**
 * The event receive services over a real database, shared by `subscription-service.test.ts`
 * and the owner-account rows (`room-destination-owner-unreadable.test.ts`).
 *
 * @module server/services/connectors/events/__tests__/subscription-service.fixtures
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { vi, type Mock } from 'vitest';
import {
  createDb,
  runMigrations,
  connectorProviderInstances,
  connections,
  type Db,
} from '@dorkos/db';
import type { ConnectorEventDefinition } from '@dorkos/shared/connector-event-schemas';
import type { ConnectorProvider } from '@dorkos/shared/connector-provider';
import type { ConnectorEventCapability } from '@dorkos/shared/connector-events';
import { ConnectionStore } from '../../connection-store.js';
import { ConnectorSubscriptionStore } from '../subscription-store.js';
import {
  ConnectorSubscriptionService,
  type ConnectorEventDestinationPolicy,
} from '../subscription-service.js';

/** The fixed clock every service here reads. */
export const now = '2026-09-07T12:00:00.000Z';
/** The one owner the fixture's provider and connection belong to. */
export const owner = { kind: 'local_install', installationId: 'owner-install' } as const;
/** The one event the fixture's provider offers. */
export const definition: ConnectorEventDefinition = {
  eventType: 'GMAIL_NEW_MESSAGE',
  displayName: 'New message',
  toolkit: 'gmail',
  toolkitVersion: '20260901',
  definitionHash: `sha256:${'a'.repeat(64)}`,
  // Shaped like a real provider's trigger config: optional fields carry a
  // `default`, and nothing says `additionalProperties`. A filter check that
  // fills defaults in refuses every filter that leaves one out.
  filterSchema: {
    type: 'object',
    title: 'NewMessageConfig',
    properties: {
      label: { type: 'string', title: 'Label', examples: ['work'] },
      userId: { type: 'string', title: 'User Id', default: 'me' },
      interval: { type: 'number', title: 'Interval', default: 1 },
    },
  },
  payloadSchema: { type: 'object' },
  deliveryMode: 'polling',
  expectedCadenceSeconds: null,
};
/** What each fixture opened, closed by the suite's `afterEach`. */
export const disposers: Array<() => void> = [];
/** What {@link fixture} hands a test. */
export interface Fixture {
  readonly db: Db;
  readonly accounts: ConnectionStore;
  readonly store: ConnectorSubscriptionStore;
  readonly service: ConnectorSubscriptionService;
  readonly request: {
    connectionId: never;
    definitionId: string;
    filter: { label: string };
    agentId: string;
    destination: { kind: 'room'; id: string };
  };
  readonly events: ConnectorEventCapability;
  readonly trigger: {
    providerTriggerRef: string;
    providerTriggerUuid: string;
    externalAccountRef: string;
    externalAccountUuid: string;
    enabled: boolean;
  };
  readonly policy: { authorize: Mock<ConnectorEventDestinationPolicy['authorize']> };
  readonly registry: { resolveProviderInstance: () => ConnectorProvider };
}

function openFixtureDb(): Db {
  const dir = mkdtempSync(join(tmpdir(), 'dork-event-consent-'));
  const db = createDb(join(dir, 'db.sqlite'));
  runMigrations(db);
  disposers.push(() => {
    db.$client.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return db;
}

/** Seed the given test database, or open a fresh one, with a provider, connection and discovered event. */
export function fixture(database?: Db): Fixture {
  const db = database ?? openFixtureDb();
  const accounts = new ConnectionStore({ db });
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
      createdAt: now,
      updatedAt: now,
    })
    .run();
  db.insert(connections)
    .values({
      id: 'account-one',
      providerInstanceId: 'provider-one',
      externalAccountRef: 'private-account',
      toolkit: 'gmail',
      label: 'work',
      status: 'active',
      createdAt: now,
      updatedAt: now,
    })
    .run();
  const store = new ConnectorSubscriptionStore(db);
  const discovered = store.discover(store.connection(owner, 'account-one'), [definition], now)[0];
  const trigger = {
    providerTriggerRef: 'trigger-shared',
    providerTriggerUuid: 'trigger-uuid',
    externalAccountRef: 'private-account',
    externalAccountUuid: 'account-uuid',
    enabled: true,
  };
  const events: ConnectorEventCapability = {
    listDefinitions: vi.fn<ConnectorEventCapability['listDefinitions']>(async () => ({
      status: 'ok',
      definitions: [definition],
    })),
    reconcileTrigger: vi.fn<ConnectorEventCapability['reconcileTrigger']>(async () => ({
      status: 'found',
      trigger,
    })),
    createTrigger: vi.fn<ConnectorEventCapability['createTrigger']>(async (input) =>
      (await input.authorizeDispatch())
        ? { status: 'ready', providerTriggerRef: trigger.providerTriggerRef, ownership: 'unproven' }
        : { status: 'denied', code: 'AUTHORITY_CHANGED' }
    ),
    setTriggerEnabled: vi.fn<ConnectorEventCapability['setTriggerEnabled']>(async (input) =>
      (await input.authorizeDispatch())
        ? { status: 'ok' }
        : { status: 'denied', code: 'AUTHORITY_CHANGED' }
    ),
    deleteTrigger: vi.fn<ConnectorEventCapability['deleteTrigger']>(async (input) =>
      (await input.authorizeDispatch())
        ? { status: 'ok' }
        : { status: 'denied', code: 'AUTHORITY_CHANGED' }
    ),
    verifyWebhook: vi.fn<ConnectorEventCapability['verifyWebhook']>(async () => ({
      status: 'rejected',
      code: 'not_used',
    })),
  };
  const registry = { resolveProviderInstance: () => ({ events }) as ConnectorProvider };
  const policy = {
    authorize: vi.fn<
      import('../subscription-service.js').ConnectorEventDestinationPolicy['authorize']
    >(() => true),
  };
  const service = new ConnectorSubscriptionService(store, registry, policy, () => now);
  const request = {
    connectionId: 'account-one' as never,
    definitionId: discovered.id,
    filter: { label: 'work' },
    agentId: 'agent-one',
    destination: { kind: 'room' as const, id: 'room-one' },
  };
  return { db, accounts, store, service, request, events, trigger, policy, registry };
}
/** One subscription row, as stored. */
export function row(db: Db, id: string) {
  return db.$client
    .prepare('SELECT * FROM connector_event_subscriptions WHERE id = ?')
    .get(id) as Record<string, unknown>;
}
