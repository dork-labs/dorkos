import { inspect } from 'node:util';
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';

/**
 * Whether login is on, read by the key-change owner bar (DOR-2678), and the
 * account that owns this install: none on a fresh install, so a key saves at
 * once; the login-on cases name one, and then a new key waits for the owner to
 * confirm it's them (DOR-4355).
 */
const posture = vi.hoisted(() => ({
  loginOn: false,
  owner: null as { id: string; name: string } | null,
}));
vi.mock('../../services/core/config-manager.js', () => ({
  configManager: {
    get: (key: string) => (key === 'auth' ? { enabled: posture.loginOn } : undefined),
    onChange: () => () => {},
  },
}));
// With login on, the real session gate would refuse these requests before the
// route's own bars, and each one sets the user the gate would have proved
// (`before` below), as the Express version stubbed `res.locals.user`.
vi.mock('../../services/core/auth/session-gate.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/core/auth/session-gate.js')>()),
  decideSessionGate: vi.fn(async () => ({ allowed: true })),
}));
vi.mock('../../services/core/auth/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/core/auth/index.js')>()),
  readOwnerAccount: () => posture.owner,
}));
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { agents, createDb, runMigrations, type Db } from '@dorkos/db';
import type {
  CredentialProvider,
  CredentialResolution,
  CredentialStore,
} from '../../services/core/credential-provider.js';
import { logger } from '../../lib/logger.js';
import { ConnectorRegistry } from '../../services/connectors/registry.js';
import {
  ConnectorProviderBootstrapper,
  TEST_CONNECTOR_PROVIDER_TYPE,
} from '../../services/connectors/bootstrap.js';
import type { ComposioHttpClient } from '../../services/connectors/providers/composio-client.js';
import type { NangoHttpClient } from '../../services/connectors/providers/nango-client.js';
import { createConnectorProvidersRoutes } from '../connector-providers.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { capabilityGroup } from '../../http/__tests__/capability-group.js';
import { providerKeyDomain } from '../../services/connectors/provider-keys/provider-key-capabilities.js';
import { connectorStoreUnavailable } from '../connector-owner-boundary.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { logger } from '../../lib/logger.js';
import { inspect } from 'node:util';
import { noopLogger } from '@dorkos/shared/logger';
import {
  confirmFixtureRequest,
  FIXTURE_BROWSER_HEADER,
  stepUpFixtureRoutes,
} from './step-up-fixture.js';

const fixtureTarget = swappableServer();
const fixtureServer = fixtureTarget.server;

/** Removing a key, on its own path and on `/invoke` (DOR-4978). */
const INVOKE_REMOVE = '/api/capabilities/connectors.remove_provider_key/invoke';

const SECRET = 'ck-super-secret-composio-key';
/** The install owner's made-up account and password, for the login-on cases. */
const OWNER_ACCOUNT = { id: 'user_owner', name: 'Owner' };
const OWNER_PASSWORD = 'made-up-owner-password';

/**
 * Hermetic vendor clients for the bootstrapper's connection check — without
 * these the PUT-credential tests would issue a real network request.
 */
const hermeticClients = {
  makeComposioClient: (): ComposioHttpClient => ({
    listToolkits: () => Promise.resolve([]),
    initiateConnection: () => Promise.reject(new Error('not used')),
    getConnectionState: () => Promise.reject(new Error('not used')),
    listConnectedAccounts: () => Promise.resolve([]),
    deleteConnectedAccount: () => Promise.resolve(),
  }),
  makeNangoClient: (): NangoHttpClient => ({
    listIntegrations: () => Promise.resolve([]),
    initiateConnection: () => Promise.reject(new Error('not used')),
    getConnectionState: () => Promise.reject(new Error('not used')),
    listConnections: () => Promise.resolve([]),
    deleteConnection: () => Promise.resolve(),
  }),
};

/** In-memory CredentialStore + CredentialProvider over one shared map. */
function fakeCredentialBackend() {
  const map = new Map<string, string>();
  const store: CredentialStore = {
    put(name, secret) {
      map.set(`file:${name}`, secret);
      return Promise.resolve(`file:${name}`);
    },
    get(name) {
      return Promise.resolve(map.get(`file:${name}`) ?? null);
    },
    delete(name) {
      map.delete(`file:${name}`);
      return Promise.resolve();
    },
  };
  const credentials: CredentialProvider = {
    resolve(ref: string): Promise<CredentialResolution> {
      const secret = map.get(ref);
      if (secret === undefined) {
        return Promise.resolve({ ok: false, reason: 'unresolved', ref, message: 'absent' });
      }
      return Promise.resolve({ ok: true, secret });
    },
  };
  return { store, credentials };
}

describe('connector-providers router', () => {
  let db: Db;
  let registry: ConnectorRegistry;
  let store: CredentialStore;
  let credentials: CredentialProvider;

  beforeEach(() => {
    posture.loginOn = false;
    posture.owner = null;
    db = createDb(':memory:');
    runMigrations(db);
    registry = new ConnectorRegistry({ db });
    ({ store, credentials } = fakeCredentialBackend());
  });

  function buildApp(opts?: {
    nangoEnv?: () => { baseUrl?: string; encryptionKey?: string };
    testConnector?: boolean;
    /** Who `sessionGate` resolved, as a browser session. */
    signedInAs?: string;
  }) {
    const bootstrapper = new ConnectorProviderBootstrapper({
      rawMcpPendingConnect: () => undefined,
      registry,
      credentials,
      nangoEnv: opts?.nangoEnv ?? (() => ({})),
      rawMcpServers: () => [],
      ...hermeticClients,
      ...(opts?.testConnector && { testConnector: { create: async () => null } }),
    });
    const doorDeps = { providerKeyDeps: { bootstrapper, credentialStore: store } };
    const ports = { prechecks: { 'connector-store': () => connectorStoreUnavailable(registry) } };
    return honoGroupListener(
      [
        // The statuses and key removal are on the mount (DOR-4978).
        capabilityGroup(providerKeyDomain, doorDeps, ports),
        {
          path: '/api/capabilities',
          routes: createCapabilitiesInvokeRoutes(
            composeRegistry([providerKeyDomain], { logger: noopLogger, ...doorDeps }),
            ports
          ),
        },
        {
          path: '/api/connectors/providers',
          routes: createConnectorProvidersRoutes({ bootstrapper, credentialStore: store }),
        },
        stepUpFixtureRoutes({
          ownerId: () => OWNER_ACCOUNT.id,
          checkPassword: async (password) => (password === OWNER_PASSWORD ? 'ok' : 'wrong'),
        }),
      ],
      {
        before: async (c, next) => {
          // A confirmable request names the browser session it came from.
          const browser = c.req.header(FIXTURE_BROWSER_HEADER);
          if (opts?.signedInAs) {
            c.set('user', {
              userId: opts.signedInAs,
              credential: 'cookie',
              ...(browser ? { sessionId: browser } : {}),
            });
          }
          await next();
        },
      }
    );
  }

  it('GET / lists both credential-gated providers, unconfigured on a bare install', async () => {
    const res = await request(fixtureTarget.mount(buildApp())).get('/api/connectors/providers');
    expect(res.status).toBe(200);
    expect(res.body.providers.map((p: { type: string }) => p.type).sort()).toEqual([
      'composio',
      'nango',
    ]);
    for (const provider of res.body.providers) {
      expect(provider).toMatchObject({ configured: false, registered: false });
      expect(typeof provider.disclosure).toBe('string');
      expect(provider.disclosure.length).toBeGreaterThan(0);
    }
    expect(res.body.appConnections).toEqual({
      ways: [],
      newApps: { status: 'setup_needed', reason: 'nothing_set_up' },
    });
  });

  // A saved key decides which account every connection's calls go out on, so
  // it is the owner's to change: never an agent's, and with login on never
  // another signed-in account's (DOR-2678).
  describe('who may change a key', () => {
    it('refuses an agent saving or removing one, and stores nothing', async () => {
      const app = fixtureTarget.mount(buildApp());
      const saved = await request(app)
        .put('/api/connectors/providers/composio/credential')
        .set('x-dorkos-agent', 'agent-token-abc')
        .send({ secret: SECRET })
        .expect(403);
      expect(saved.headers['content-type']).toContain('application/problem+json');
      expect(saved.body).toMatchObject({
        code: 'person_only',
        detail: 'Only you can change the keys DorkOS uses to reach apps, in the app.',
      });
      expect(saved.body).not.toHaveProperty('error');
      for (const removed of [
        await request(app)
          .delete('/api/connectors/providers/composio/credential')
          .set('x-dorkos-agent', 'agent-token-abc'),
        await request(app)
          .post(INVOKE_REMOVE)
          .set('x-dorkos-agent', 'agent-token-abc')
          .send({ provider: 'composio' }),
      ]) {
        expect(removed.status).toBe(403);
        expect(removed.body).toMatchObject({
          code: 'person_only',
          detail: 'Only you can change the keys DorkOS uses to reach apps, in the app.',
        });
      }
      expect(await store.get('composio.apiKey')).toBeNull();
      expect(registry.resolveProvider('composio')).toBeUndefined();
    });

    it('with login on, refuses a signed-in account that does not own this DorkOS', async () => {
      posture.loginOn = true;
      posture.owner = OWNER_ACCOUNT;
      const app = fixtureTarget.mount(buildApp({ signedInAs: 'user_member' }));
      const res = await request(app)
        .put('/api/connectors/providers/composio/credential')
        .send({ secret: SECRET })
        .expect(403);
      expect(res.body).toMatchObject({
        code: 'owner_only',
        detail: 'Only the owner of this DorkOS can change the keys it uses.',
      });
      // An unknown kind of key too: who is asking is answered first.
      for (const removed of [
        await request(app).delete('/api/connectors/providers/composio/credential'),
        await request(app).delete('/api/connectors/providers/gmail/credential'),
        await request(app).post(INVOKE_REMOVE).send({ provider: 'composio' }),
      ]) {
        expect(removed.status).toBe(403);
        expect(removed.body).toMatchObject({
          code: 'owner_only',
          detail: 'Only the owner of this DorkOS can change the keys it uses.',
        });
      }
      expect(registry.resolveProvider('composio')).toBeUndefined();
    });

    it('with login on, lets the owner signed in to the app save one once they confirm', async () => {
      posture.loginOn = true;
      posture.owner = OWNER_ACCOUNT;
      const app = fixtureTarget.mount(buildApp({ signedInAs: 'user_owner' }));
      const held = await request(app)
        .put('/api/connectors/providers/composio/credential')
        .send({ secret: SECRET });
      // Without a browser session to confirm from, nothing is held or saved.
      expect(held.status).toBe(403);
      expect(registry.resolveProvider('composio')).toBeUndefined();
      const saved = await confirmFixtureRequest(
        request(app).put('/api/connectors/providers/composio/credential').send({ secret: SECRET }),
        fixtureServer,
        OWNER_PASSWORD
      );
      expect(saved.status).toBe(200);
      expect(JSON.stringify(saved.body)).not.toContain(SECRET);
      expect(registry.resolveProvider('composio')).toBeDefined();
    });
  });

  it('PUT credential stores the key and registers the provider live (no restart)', async () => {
    const app = buildApp();
    expect(registry.resolveProvider('composio')).toBeUndefined();

    const res = await request(fixtureTarget.mount(app))
      .put('/api/connectors/providers/composio/credential')
      .send({ secret: SECRET });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ type: 'composio', configured: true, registered: true });
    // The registry now serves the provider — the same seam a session reads.
    expect(registry.resolveProvider('composio')).toBeDefined();
    // The status list agrees.
    const list = await request(fixtureServer).get('/api/connectors/providers');
    const composio = list.body.providers.find((p: { type: string }) => p.type === 'composio');
    expect(composio).toMatchObject({ configured: true, registered: true });
    // …and so does the way new apps use: the key just saved, used without asking.
    expect(list.body.appConnections.newApps).toMatchObject({
      status: 'ready',
      way: { kind: 'own_key', type: 'composio', signInThrough: 'Composio' },
    });
  });

  it('blocks provider reads and credential writes when the canonical migration failed', async () => {
    db = createDb(':memory:');
    runMigrations(db);
    db.insert(agents)
      .values({
        id: 'agent-a',
        name: 'Agent A',
        runtime: 'claude-code',
        projectPath: '/agents/a',
        registeredAt: new Date(0).toISOString(),
        updatedAt: new Date(0).toISOString(),
      })
      .run();
    db.$client
      .prepare(
        'INSERT INTO agent_connector_attachments(agent_id, account_id, attached_at) VALUES (?, ?, ?)'
      )
      .run('agent-a', 'private-provider-ref', new Date(0).toISOString());
    registry = new ConnectorRegistry({ db });
    const app = buildApp();

    const get = await request(fixtureTarget.mount(app)).get('/api/connectors/providers');
    const put = await request(fixtureServer)
      .put('/api/connectors/providers/composio/credential')
      .send({ secret: SECRET });

    // The store's answer comes before who is asking, on both doors.
    for (const removed of [
      await request(fixtureServer)
        .delete('/api/connectors/providers/composio/credential')
        .set('x-dorkos-agent', 'agent-token-abc'),
      await request(fixtureServer).post(INVOKE_REMOVE).send({ provider: 'composio' }),
    ]) {
      expect(removed.status).toBe(503);
      expect(removed.body.detail).toBe(put.body.detail);
    }
    expect(get.status).toBe(503);
    expect(put.status).toBe(503);
    expect(await store.get('composio-api-key')).toBeNull();
    expect(JSON.stringify([get.body, put.body])).not.toContain('private-provider-ref');
  });

  it('DELETE credential unregisters the provider and is idempotent (missing key still 200)', async () => {
    const app = buildApp();
    await request(fixtureTarget.mount(app))
      .put('/api/connectors/providers/composio/credential')
      .send({ secret: SECRET });
    expect(registry.resolveProvider('composio')).toBeDefined();

    const first = await request(fixtureServer).delete(
      '/api/connectors/providers/composio/credential'
    );
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ type: 'composio', configured: false, registered: false });
    expect(registry.resolveProvider('composio')).toBeUndefined();

    // Deleting again (nothing stored) still answers 200 with the same status.
    const again = await request(fixtureServer).delete(
      '/api/connectors/providers/composio/credential'
    );
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ configured: false, registered: false });
  });

  it('removes one through /invoke as on its own path', async () => {
    const app = fixtureTarget.mount(buildApp());
    await request(app)
      .put('/api/connectors/providers/composio/credential')
      .send({ secret: SECRET });
    const removed = await request(app).post(INVOKE_REMOVE).send({ provider: 'composio' });
    expect(removed.status).toBe(200);
    expect(registry.resolveProvider('composio')).toBeUndefined();
  });

  it('keeps an error’s own words out of the answer and the log', async () => {
    const marker = 'made-up-private-marker';
    const spies = (['debug', 'info', 'warn', 'error'] as const).map((level) =>
      vi.spyOn(logger, level)
    );
    vi.spyOn(store, 'delete').mockRejectedValue(new TypeError(marker));
    const res = await request(fixtureTarget.mount(buildApp())).delete(
      '/api/connectors/providers/composio/credential'
    );
    expect(res.status).toBe(500);
    expect(res.body).toMatchObject({
      code: 'internal_error',
      detail: 'DorkOS hit an error. It’s in the server log.',
    });
    expect(res.text).not.toContain(marker);
    const logged = inspect(
      spies.flatMap((spy) => spy.mock.calls),
      { depth: 8 }
    );
    expect(logged).toContain('TypeError');
    expect(logged).not.toContain(marker);
    vi.restoreAllMocks();
  });

  it('surfaces the Nango configured-but-refused error text on the status', async () => {
    const app = buildApp({ nangoEnv: () => ({ baseUrl: 'http://localhost:3003' }) });

    const res = await request(fixtureTarget.mount(app))
      .put('/api/connectors/providers/nango/credential')
      .send({ secret: 'sk-nango-secret' });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ type: 'nango', configured: true, registered: false });
    expect(res.body.error).toMatch(/NANGO_ENCRYPTION_KEY/);
  });

  it('400s an unknown provider and an empty secret (Express 5 empty body)', async () => {
    const app = buildApp();

    const unknown = await request(fixtureTarget.mount(app))
      .put('/api/connectors/providers/gmail/credential')
      .send({ secret: SECRET });
    expect(unknown.status).toBe(400);
    expect(unknown.body).toMatchObject({
      code: 'invalid_request',
      detail: 'DorkOS doesn’t use a key of this kind. Nothing was saved.',
    });

    const emptyBody = await request(fixtureServer)
      .put('/api/connectors/providers/composio/credential')
      .send();
    expect(emptyBody.status).toBe(400);

    const emptySecret = await request(fixtureServer)
      .put('/api/connectors/providers/composio/credential')
      .send({ secret: '' });
    expect(emptySecret.status).toBe(400);

    const unknownDelete = await request(fixtureServer).delete(
      '/api/connectors/providers/gmail/credential'
    );
    expect(unknownDelete.status).toBe(400);
    expect(unknownDelete.body).toMatchObject({
      code: 'invalid_request',
      detail: 'DorkOS doesn’t use a key of this kind. Nothing was removed.',
    });
  });

  it('accepts test-connector only when the test-mode spec is wired', async () => {
    const withoutTestMode = await request(fixtureTarget.mount(buildApp()))
      .put(`/api/connectors/providers/${TEST_CONNECTOR_PROVIDER_TYPE}/credential`)
      .send({ secret: 'test-key' });
    expect(withoutTestMode.status).toBe(400);

    const withTestMode = await request(fixtureTarget.mount(buildApp({ testConnector: true })))
      .put(`/api/connectors/providers/${TEST_CONNECTOR_PROVIDER_TYPE}/credential`)
      .send({ secret: 'test-key' });
    expect(withTestMode.status).toBe(200);
    // The key is stored (configured), the scripted provider arrives with Slice E.
    expect(withTestMode.body).toMatchObject({
      type: TEST_CONNECTOR_PROVIDER_TYPE,
      configured: true,
    });
  });

  describe('the shape of a saved key', () => {
    const PATH = '/api/connectors/providers/composio/credential';
    const NAMES = ['error', 'fatal', 'warn', 'log', 'info', 'success', 'debug', 'trace'] as const;
    let levels: { mock: { calls: unknown[][] } }[];
    beforeEach(() => {
      levels = NAMES.map((name) => vi.spyOn(logger, name));
    });
    afterEach(() => {
      const logged = levels.map((level) => level.mock.calls);
      vi.restoreAllMocks();
      expect(inspect(logged, { depth: null })).not.toContain('example-key');
    });
    const save = (secret: string) =>
      request(fixtureTarget.mount(buildApp())).put(PATH).send({ secret });

    it.each(['example-key-a\n', 'example-key-a\r\n', ' \t\nexample-key-a\t '])(
      'saves %j without the space around it',
      async (secret) => {
        const res = await save(secret);
        expect(res.status).toBe(200);
        expect(res.body).toMatchObject({ configured: true, registered: true });
        expect(await store.get('composio-api-key')).toBe('example-key-a');
        expect(res.text).not.toContain('example-key');
      }
    );

    it.each(['\n', '\r', '\t', '\0', '\x07', '\x1b'])(
      'refuses a key with %j inside it, and saves nothing',
      async (character) => {
        const res = await save(`example-key-a${character}example-key-b`);
        expect(res.status).toBe(400);
        expect(res.body).toMatchObject({
          code: 'invalid_request',
          detail: '`secret`: A key can’t hold a line break or other control character.',
        });
        expect(res.text).not.toContain('example-key');
        expect(await store.get('composio-api-key')).toBeNull();
      }
    );

    it('answers a key of only spaces and line breaks as an empty one', async () => {
      const empty = await save('');
      const blank = await save(' \r\n\t');
      expect(blank.status).toBe(400);
      expect(blank.body).toEqual(empty.body);
      expect(await store.get('composio-api-key')).toBeNull();
    });

    it.each(['answers', 'fails'])(
      'loads a stored key as it is when its check %s',
      async (check) => {
        const stored = 'example-key-a\nexample-key-b\n';
        await store.put('composio-api-key', stored);
        const client = hermeticClients.makeComposioClient();
        const makeComposioClient = vi.fn((_: { apiKey: string }) => ({
          ...client,
          listConnectedAccounts: () =>
            check === 'answers' ? Promise.resolve([]) : Promise.reject(new TypeError(stored)),
        }));
        const bootstrapper = new ConnectorProviderBootstrapper({
          rawMcpPendingConnect: () => undefined,
          registry,
          credentials,
          nangoEnv: () => ({}),
          rawMcpServers: () => [],
          ...hermeticClients,
          makeComposioClient,
        });
        await bootstrapper.registerBootProviders();
        bootstrapper.stop();
        expect(makeComposioClient.mock.calls[0]![0].apiKey).toBe(stored);
        expect(registry.resolveProvider('composio') !== undefined).toBe(check === 'answers');
      }
    );
  });

  it('never echoes the secret in any response', async () => {
    const app = buildApp({ nangoEnv: () => ({ baseUrl: 'http://localhost:3003' }) });
    const responses = [
      await request(fixtureTarget.mount(app))
        .put('/api/connectors/providers/composio/credential')
        .send({ secret: SECRET }),
      await request(fixtureServer)
        .put('/api/connectors/providers/nango/credential')
        .send({ secret: SECRET }),
      await request(fixtureServer).get('/api/connectors/providers'),
      await request(fixtureServer).delete('/api/connectors/providers/composio/credential'),
      await request(fixtureServer)
        .put('/api/connectors/providers/composio/credential')
        .send({ secret: '' }),
    ];
    for (const res of responses) {
      expect(JSON.stringify(res.body)).not.toContain(SECRET);
      expect(res.text).not.toContain(SECRET);
    }
  });
});
