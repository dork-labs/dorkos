/**
 * The anonymous connection usage events (DOR-5002). `connection_granted` is
 * sent when an agent's level on a connection rises, naming only an app on the
 * fixed list (anything else is `other`) and the level; a narrowing is not a
 * grant. `connection_removed` is sent once per account actually removed.
 * Same database and registry setup as `connector-lifecycle-service.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { connections, createDb, eq, runMigrations, type Db } from '@dorkos/db';
import {
  ConnectionIdSchema,
  ConnectorProviderInstanceIdSchema,
  type ConnectorAccessLevel,
} from '@dorkos/shared/connector-schemas';
import type { TelemetryEventInput } from '@dorkos/shared/telemetry-events';
import { FakeConnectorProvider } from '@dorkos/test-utils';
import { ConnectorAuthenticationFlowService } from '../resources/authentication-flow-service.js';
import { ConnectorLifecycleService } from '../resources/lifecycle-service.js';
import { recordAccessLevel, type AccessLevelSubject } from '../execution/access-levels.js';
import { ConnectorRegistry } from '../registry.js';
import { setProductEventSink } from '../../../lib/telemetry-events/product-events.js';

const OWNER = { kind: 'local_install', installationId: 'install-a' } as const;
const PROVIDER_ID = ConnectorProviderInstanceIdSchema.parse('provider-a');
const GITHUB = ConnectionIdSchema.parse('connection-github');
const UNLISTED = ConnectionIdSchema.parse('connection-unlisted');
const NOW = '2026-09-06T18:00:00.000Z';

describe('connection usage events', () => {
  let db: Db;
  let registry: ConnectorRegistry;
  let events: TelemetryEventInput[];

  /** Seed one connected account for `toolkit`. */
  function connect(id: string, toolkit: string) {
    db.insert(connections)
      .values({
        id,
        providerInstanceId: PROVIDER_ID,
        externalAccountRef: `provider-account-${toolkit}`,
        toolkit,
        label: `Work ${toolkit}`,
        status: 'active',
        lifecycleState: 'connected',
        enabled: true,
        grantReconciliationStatus: 'ready',
        accountKey: 'material-a',
        createdAt: NOW,
        updatedAt: NOW,
      })
      .run();
  }

  /** Set one subject's level on a connection (every agent by default), as a grant change does. */
  async function setLevel(
    connectionId: string,
    level: ConnectorAccessLevel | undefined,
    subject: AccessLevelSubject = { kind: 'every_agent' }
  ) {
    db.transaction((tx) =>
      recordAccessLevel(tx, {
        connectionId,
        subject,
        level,
        createdBy: 'owner-a',
        now: NOW,
      })
    );
    // The grant is reported on a microtask, after the write's transaction.
    await Promise.resolve();
  }

  beforeEach(() => {
    db = createDb(':memory:');
    runMigrations(db);
    registry = new ConnectorRegistry({
      db,
      configuredOwner: { ownerKind: OWNER.kind, ownerId: OWNER.installationId },
    });
    registry.register(
      new FakeConnectorProvider({ instanceId: PROVIDER_ID, custody: 'self-host' }),
      'material-a'
    );
    connect(GITHUB, 'github');
    connect(UNLISTED, 'acme-crm');
    events = [];
    setProductEventSink((e) => events.push(e));
  });

  afterEach(() => {
    setProductEventSink(null);
    db.$client.close();
  });

  describe('connection_granted', () => {
    it('reports a first grant with the app and level', async () => {
      await setLevel(GITHUB, 'read');
      expect(events).toEqual([
        { event: 'connection_granted', properties: { app: 'github', level: 'read' } },
      ]);
    });

    it('reports nothing for a grant whose transaction rolled back', async () => {
      expect(() =>
        db.transaction((tx) => {
          recordAccessLevel(tx, {
            connectionId: GITHUB,
            subject: { kind: 'every_agent' },
            level: 'read',
            createdBy: 'owner-a',
            now: NOW,
          });
          throw new Error('a later step failed');
        })
      ).toThrow('a later step failed');
      await Promise.resolve();
      expect(events).toEqual([]);
    });

    // DOR-5723: only a level counts. Every grant writer goes through
    // recordAccessLevel, and a choice of exact actions arrives as no level, so
    // this pins the one place a grant is reported.
    it('reports a level given to one agent, but not exact actions', async () => {
      const agent = { kind: 'agent', agentId: 'agent-a' } as const;
      await setLevel(GITHUB, undefined, agent);
      expect(events).toEqual([]);

      await setLevel(GITHUB, 'read', agent);
      expect(events).toEqual([
        { event: 'connection_granted', properties: { app: 'github', level: 'read' } },
      ]);
    });

    it('names an app off the fixed list as other', async () => {
      await setLevel(UNLISTED, 'read-write');
      expect(events).toEqual([
        { event: 'connection_granted', properties: { app: 'other', level: 'read-write' } },
      ]);
    });

    it('reports a widening, but not a narrowing or the same level again', async () => {
      await setLevel(GITHUB, 'read');
      await setLevel(GITHUB, 'read-write');
      expect(events.map((e) => e.properties)).toEqual([
        { app: 'github', level: 'read' },
        { app: 'github', level: 'read-write' },
      ]);
      events.length = 0;

      await setLevel(GITHUB, 'read');
      await setLevel(GITHUB, 'read');
      await setLevel(GITHUB, undefined);

      expect(events).toEqual([]);
    });
  });

  describe('connection_removed', () => {
    it('fires once when an account is removed, and not for removing it again', () => {
      const service = new ConnectorLifecycleService({
        db,
        registry,
        authenticationFlows: new ConnectorAuthenticationFlowService({ db, registry }),
        authorityCleanup: {
          revokeConnection: vi.fn(),
          revokeAgent: vi.fn(),
          revokeAgentConnection: vi.fn(),
        },
      });
      registry.recordDisconnect(GITHUB);
      db.update(connections)
        .set({ externalCleanupState: 'complete' })
        .where(eq(connections.id, GITHUB))
        .run();

      service.remove(OWNER, GITHUB);
      expect(events).toEqual([{ event: 'connection_removed', properties: {} }]);

      service.remove(OWNER, GITHUB);
      expect(events).toHaveLength(1);
    });
  });
});
