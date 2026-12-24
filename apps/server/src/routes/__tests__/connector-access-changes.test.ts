/**
 * The person's access-change doors: owner only, with the reason exactly as written. The list,
 * one change and Undo are capabilities on the mount (DOR-4978), all behind the same bar.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { connectionGrantChanges, connections, createDb, runMigrations, type Db } from '@dorkos/db';
import { ConnectorProviderInstanceIdSchema } from '@dorkos/shared/connector-schemas';
import { FakeConnectorProvider } from '@dorkos/test-utils';
import { ConnectorRegistry } from '../../services/connectors/registry.js';
import type { RequestUser } from '../../services/core/auth/session-gate.js';
import { initConfigManager } from '../../services/core/config-manager.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { AccessNarrowingError } from '../../services/connectors/access/access-narrowing.js';
import { accessChangeReads } from '../../services/connectors/access/access-change-ledger.js';
import { capabilityGroup } from '../../http/__tests__/capability-group.js';
import {
  connectionAccessDomain,
  type ConnectionAccessDeps,
} from '../../services/connectors/owner-access/owner-access-capabilities.js';
import { connectionRequestDomain } from '../../services/connectors/owner-requests/owner-request-capabilities.js';
import type { ConnectionOwnerDeps } from '../../services/connectors/resources/owner-capabilities.js';
import { managedCloudRefusalCode } from '../managed-cloud-error.js';

const OWNER = { kind: 'local_install', installationId: 'install-a' } as const;
const fixtureTarget = swappableServer();
const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-access-changes-'));
beforeAll(() => {
  initConfigManager(configDir);
});
afterAll(() => {
  fs.rmSync(configDir, { recursive: true, force: true });
});

describe('access-change routes', () => {
  const narrowing = { undo: vi.fn() };
  let db: Db;

  beforeEach(() => {
    vi.clearAllMocks();
    narrowing.undo.mockResolvedValue({ undoId: 'undo-a' });
    db = createDb(':memory:');
    runMigrations(db);
  });

  function buildApp(options: { user?: RequestUser; loginEnabled?: boolean } = {}) {
    const bar = {
      resolveOwner: () => OWNER,
      loginEnabled: () => options.loginEnabled ?? false,
      trustedOrigins: () => ['http://localhost:4242'],
      isAccountOwner: (user: RequestUser | undefined) => user?.userId === 'user-a',
    };
    const doors = { ledger: accessChangeReads(db) } as unknown as ConnectionAccessDeps;
    const owned = {
      narrowing,
      cloudRefusalCode: managedCloudRefusalCode,
    } as unknown as ConnectionOwnerDeps;
    return honoGroupListener(
      [
        capabilityGroup(
          connectionAccessDomain,
          { connectionAccessDeps: doors },
          { accountDecision: bar }
        ),
        capabilityGroup(
          connectionRequestDomain,
          { connectionOwnerDeps: owned },
          { accountDecision: bar }
        ),
      ],
      {
        before: async (c, next) => {
          if (options.user) c.set('user', options.user);
          await next();
        },
      }
    );
  }

  it.each([
    ['get', '/api/connectors/access-changes'],
    ['post', '/api/connectors/access-changes/change-a/reversal'],
    ['get', '/api/connectors/access-changes/change-a'],
  ] as const)(
    'refuses an agent, an approval token and a foreign page on %s %s',
    async (method, url) => {
      await request(fixtureTarget.mount(buildApp()))
        [method](url)
        .set('X-DorkOS-Agent', 'agent-a')
        .expect(403);
      await request(fixtureTarget.mount(buildApp()))
        [method](url)
        .set('x-dorkos-approval', 'token')
        .expect(403);
      await request(fixtureTarget.mount(buildApp()))
        [method](url)
        .set('Origin', 'https://evil.example')
        .expect(403);
      await request(
        fixtureTarget.mount(
          buildApp({ user: { userId: 'user-b', credential: 'cookie' }, loginEnabled: true })
        )
      )
        [method](url)
        .set('Origin', 'http://localhost:4242')
        .expect(403);
      expect(narrowing.undo).not.toHaveBeenCalled();
    }
  );

  it('lets the owner list changes and undo one', async () => {
    await request(fixtureTarget.mount(buildApp()))
      .get('/api/connectors/access-changes')
      .expect(200, { changes: [], nextCursor: null });
    await request(fixtureTarget.mount(buildApp()))
      .post('/api/connectors/access-changes/change-a/reversal')
      .expect(200, { changeId: 'change-a', undoId: 'undo-a' });
    expect(narrowing.undo).toHaveBeenCalledWith(OWNER, 'change-a');
  });

  /** One owned connection, and one change made at each of `times`, ids in that order. */
  function seedChanges(times: readonly string[]) {
    const provider = new FakeConnectorProvider({
      instanceId: ConnectorProviderInstanceIdSchema.parse('provider-a'),
      type: 'fake',
      custody: 'self-host',
      toolkitVersion: 'v1',
    });
    new ConnectorRegistry({
      db,
      configuredOwner: { ownerKind: 'local_install', ownerId: OWNER.installationId },
    }).register(provider, 'material-a');
    db.insert(connections)
      .values({
        id: 'connection-a',
        providerInstanceId: provider.instanceId,
        externalAccountRef: 'external-a',
        toolkit: 'gmail',
        label: 'Work Gmail',
        status: 'active',
        lifecycleState: 'connected',
        enabled: true,
        grantReconciliationStatus: 'ready',
        createdAt: times[0]!,
        updatedAt: times[0]!,
      })
      .run();
    times.forEach((createdAt, i) =>
      db
        .insert(connectionGrantChanges)
        .values({
          id: `change-${String(i).padStart(2, '0')}`,
          kind: 'narrow_own',
          outcome: 'applied',
          actorKind: 'agent',
          actorId: 'agent-a',
          targetAgentId: 'agent-a',
          connectionId: 'connection-a',
          reason: 'Not using it.',
          createdAt,
        })
        .run()
    );
  }

  it('pages every change newest first, a same-time tie broken by id, and refuses a foreign cursor', async () => {
    // Five changes in one millisecond: only the id orders them, so a cursor
    // on the time alone would skip the rest of the tie at a page boundary.
    const at = '2026-11-08T12:00:00.000Z';
    seedChanges([at, at, at, at, at, '2026-11-08T12:00:01.000Z']);
    const app = fixtureTarget.mount(buildApp());
    const ids: string[] = [];
    let cursor: string | null = null;
    do {
      const body: { changes: { changeId: string }[]; nextCursor: string | null } = (
        await request(app)
          .get('/api/connectors/access-changes')
          .query({ limit: 2, ...(cursor ? { cursor } : {}) })
          .expect(200)
      ).body;
      ids.push(...body.changes.map((c) => c.changeId));
      cursor = body.nextCursor;
    } while (cursor);
    expect(ids).toEqual([
      'change-05',
      'change-04',
      'change-03',
      'change-02',
      'change-01',
      'change-00',
    ]);

    const first = await request(app).get('/api/connectors/access-changes?limit=1').expect(200);
    for (const bad of ['not-a-cursor', first.body.nextCursor]) {
      await request(app)
        .get('/api/connectors/access-changes')
        // The second is a real cursor, given under no filter: another list's.
        .query({ cursor: bad, ...(bad === 'not-a-cursor' ? {} : { agentId: 'agent-a' }) })
        .expect(400)
        .expect((res) => expect(res.body.code).toBe('invalid_request'));
    }
  });

  it('answers one change the owner does not have with 404', async () => {
    await request(fixtureTarget.mount(buildApp()))
      .get('/api/connectors/access-changes/change-z')
      .expect(404)
      .expect((res) => {
        expect(res.headers['content-type']).toContain('application/problem+json');
        expect(res.body).toMatchObject({ code: 'not_found', detail: 'Nothing to show there.' });
        expect(res.body).not.toHaveProperty('error');
      });
  });

  it('answers a stale Undo with 412 and an unknown one with 404', async () => {
    narrowing.undo.mockRejectedValueOnce(new AccessNarrowingError('UNDO_STALE'));
    await request(fixtureTarget.mount(buildApp()))
      .post('/api/connectors/access-changes/change-a/reversal')
      .expect(412)
      .expect((res) => expect(res.body.code).toBe('precondition_failed'));
    narrowing.undo.mockRejectedValueOnce(new AccessNarrowingError('UNDO_NOT_FOUND'));
    await request(fixtureTarget.mount(buildApp()))
      .post('/api/connectors/access-changes/change-z/reversal')
      .expect(404);
  });
});
