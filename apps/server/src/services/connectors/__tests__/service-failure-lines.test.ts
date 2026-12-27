/**
 * What the connection services log when a service's call fails outside a request: the kind of
 * error, at start-up, on a re-check and on the reads that run in the background.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { inspect } from 'node:util';
import { connections } from '@dorkos/db';
import { FakeConnectorProvider } from '@dorkos/test-utils';
import type { ConnectorProviderInstanceId } from '@dorkos/shared/connector-provider';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { logger } from '../../../lib/logger.js';
import { ManagedConnectorCloudError } from '../../core/auth/cloud-link-client.js';
import { TrustedConnectionSharing } from '../access/trusted-sharing.js';
import { ConnectorProviderBootstrapper, WAY_RECHECK_DELAYS_MS } from '../bootstrap.js';
import { legacyDefaultProviderInstanceId } from '../legacy-connection-migration.js';
import { NangoEncryptionKeyError } from '../providers/nango.js';
import { ConnectorCatalogCache } from '../resources/catalog-cache.js';
import { ConnectorRegistry } from '../registry.js';
import { ConnectorReconciliationService } from '../reconciliation-service.js';
import { CatalogLogoService } from '../resources/catalog-logos.js';
import { LevelFollower } from '../resources/level-follower.js';
import { SignInRefresher } from '../resources/sign-in-refresh.js';
import {
  VALID_ENCRYPTION_KEY,
  fakeNangoClient,
  managedCloud,
  useBootstrapHarness,
} from './bootstrap/bootstrap.fixtures.js';

/** Put marked words everywhere an error can hold them. */
const marked = <E extends Error>(error: E): E =>
  Object.assign(error, {
    message: 'made-up-message-words',
    cause: new Error('made-up-cause-words'),
    code: 'made-up-service-code',
  });
const failure = () => marked(new TypeError());
const fail = () => Promise.reject(failure());

const NAMES = ['error', 'fatal', 'warn', 'log', 'info', 'success', 'debug', 'trace'] as const;
let levels: { mock: { calls: unknown[][] }; mockClear: () => unknown }[];

beforeEach(() => {
  levels = NAMES.map((name) => vi.spyOn(logger, name).mockImplementation(() => {}));
});
afterEach(() => vi.restoreAllMocks());

/** Check the one failure line, and that no level holds any of the marked words. */
function expectOnlyLine(...line: unknown[]) {
  const [errors, , warnings] = levels.map((level) => level.mock.calls);
  expect([...errors!, ...warnings!]).toEqual([line]);
  expect(
    inspect(
      levels.map((level) => level.mock.calls),
      { depth: null }
    )
  ).not.toMatch(/made-up/);
}

describe('connection start-up lines', () => {
  const h = useBootstrapHarness();
  const composio = legacyDefaultProviderInstanceId('composio') as ConnectorProviderInstanceId;

  /** A DorkOS account way whose listing each test sets. */
  function hosted() {
    const provider = new FakeConnectorProvider({
      instanceId: 'managed-provider' as never,
      type: 'dorkos-managed',
      custody: 'managed',
    });
    const bootstrapper = h.makeBootstrapper({
      managedCloud: managedCloud(
        () => true,
        () => provider
      ),
    });
    return { provider, bootstrapper };
  }

  /** A Nango way with these client parts. */
  function nango(client: () => ReturnType<typeof fakeNangoClient>) {
    h.secrets.set('file:nango-secret-key', 'example-key');
    const bootstrapper = new ConnectorProviderBootstrapper({
      ...h.bootstrapperOptions(),
      nangoEnv: () => ({
        baseUrl: 'https://nango.example.test',
        encryptionKey: VALID_ENCRYPTION_KEY,
      }),
      makeNangoClient: client,
    });
    h.built.push(bootstrapper);
    return bootstrapper;
  }

  it('logs the kind of error when a key fails its check', async () => {
    h.secrets.set('file:composio-api-key', 'example-key');
    await h.makeBootstrapper({ composioProbeError: failure() }).reload('composio');
    expectOnlyLine('[Connectors] Composio managed backend failed its connection check: TypeError');
  });

  it('logs the kind of error when a setup is refused', async () => {
    const refusal = marked(new NangoEncryptionKeyError('missing'));
    await nango(() => {
      throw refusal;
    }).reload('nango');
    expectOnlyLine('[Connectors] Nango self-host backend refused: NangoEncryptionKeyError');
  });

  it('logs the kind of error when saved accounts cannot move to their apps', async () => {
    let reads = 0;
    const listIntegrations = () => (++reads === 1 ? Promise.resolve([]) : fail());
    await nango(() => ({ ...fakeNangoClient(), listIntegrations })).reload('nango');
    expectOnlyLine(
      '[Connectors] Nango self-host backend could not move saved accounts to their apps: TypeError'
    );
  });

  it('logs the kind of error when a working key stops answering', async () => {
    h.secrets.set('file:composio-api-key', 'example-key');
    const bootstrapper = h.makeBootstrapper();
    await bootstrapper.reload('composio');
    h.registry.resolveProviderInstance(composio)!.listAccounts = fail;
    await bootstrapper.recheckWay(composio);
    expectOnlyLine('[Connectors] Composio managed backend stopped answering: TypeError');
  });

  it('logs the kind of error when the DorkOS account fails its check', async () => {
    const { provider, bootstrapper } = hosted();
    provider.listAccounts = fail;
    await bootstrapper.registerBootProviders();
    expectOnlyLine('[Connectors] DorkOS managed provider failed its connection check: TypeError');
  });

  it('logs the kind of error when the DorkOS account fails its recovery check', async () => {
    const { provider, bootstrapper } = hosted();
    provider.listAccounts = fail;
    await bootstrapper.recoverManagedCloud();
    expectOnlyLine('[Connectors] DorkOS managed provider recovery check failed: TypeError');
  });

  it('logs the kind of error, with its category and status, when the DorkOS account stops answering', async () => {
    const { provider, bootstrapper } = hosted();
    await bootstrapper.registerBootProviders();
    const refusal = new ManagedConnectorCloudError('unavailable', {
      status: 503,
      cause: new Error('made-up-cause-words'),
    });
    refusal.message = 'made-up-message-words';
    provider.listAccounts = () => Promise.reject(refusal);
    await bootstrapper.recheckWay(provider.instanceId);
    expectOnlyLine(
      '[Connectors] DorkOS managed provider stopped answering: ' +
        'ManagedConnectorCloudError (code=unavailable, status=503)'
    );
  });
});

describe('lines after the DorkOS account changes', () => {
  const h = useBootstrapHarness();
  afterEach(() => vi.useRealTimers());

  /** Link the DorkOS account again, with one saved account the new link does not list. */
  async function linkAgain(listeners: object) {
    const provider = new FakeConnectorProvider({
      instanceId: 'managed-provider' as never,
      type: 'dorkos-managed',
      custody: 'managed',
    });
    let digest = 'link-a';
    const bootstrapper = new ConnectorProviderBootstrapper({
      ...h.bootstrapperOptions(),
      managedCloud: {
        ...managedCloud(
          () => true,
          () => provider
        ),
        executionConfigDigest: () => digest,
      },
      ...listeners,
    });
    h.built.push(bootstrapper);
    await bootstrapper.registerBootProviders();
    const at = '2026-12-01T00:00:00.000Z';
    h.db
      .insert(connections)
      .values({
        id: 'connection-a',
        providerInstanceId: provider.instanceId,
        externalAccountRef: 'account-a',
        toolkit: 'gmail',
        label: 'Gmail',
        status: 'active',
        grantReconciliationStatus: 'ready',
        createdAt: at,
        updatedAt: at,
      })
      .run();
    digest = 'link-b';
    await bootstrapper.reloadManagedCloud();
  }
  const listener = () => {
    throw failure();
  };

  it('logs the kind of error when changes cannot be sent again', async () => {
    await linkAgain({ onRelinked: listener });
    expectOnlyLine('[Connectors] Could not send changes again after linking again', {
      error: 'TypeError',
    });
  });

  it('logs the kind of error when closed connections cannot be recorded', async () => {
    await linkAgain({ onClosedByNewLink: listener });
    expectOnlyLine('[Connectors] Could not record connections closed by a new link', {
      error: 'TypeError',
    });
  });

  it('logs the kind of error when an automatic check fails', async () => {
    vi.useFakeTimers();
    const provider = new FakeConnectorProvider({ type: 'dorkos-managed', custody: 'managed' });
    provider.listAccounts = fail;
    const cloud = managedCloud(
      () => true,
      () => provider
    );
    await h.makeBootstrapper({ managedCloud: cloud }).registerBootProviders();
    levels.forEach((level) => level.mockClear());
    cloud.executionConfigDigest = listener;
    await vi.advanceTimersByTimeAsync(WAY_RECHECK_DELAYS_MS[0]!);
    expectOnlyLine('[Connectors] Automatic way check failed', {
      key: 'dorkos-managed',
      error: 'TypeError',
    });
  });
});

describe('background connection lines', () => {
  const h = useBootstrapHarness();

  it('logs the kind of error when a new share cannot read its app', async () => {
    await new TrustedConnectionSharing({
      db: h.db,
      config: { get: () => undefined, set: () => {} } as never,
      reconciliation: { followCatalog: fail },
    }).follow('connection-a');
    expectOnlyLine('[Connectors] Could not read the app for a new share yet', {
      connectionId: 'connection-a',
      error: 'TypeError',
    });
  });

  it('logs the kind of error when an app list cannot be refreshed', async () => {
    const provider = new FakeConnectorProvider({ type: 'composio' });
    provider.listToolkitPage = fail;
    const read = new ConnectorCatalogCache({}).read(
      provider,
      'digest-a',
      new AbortController().signal
    );
    await expect(read).rejects.toThrow(TypeError);
    expectOnlyLine('[Connectors] Could not refresh the composio app list', { error: 'TypeError' });
  });

  it('logs the kind of error when a logo cannot be fetched', async () => {
    const dorkHome = await mkdtemp(path.join(os.tmpdir(), 'dork-lines-'));
    try {
      await new CatalogLogoService({ dorkHome, logoUrlFor: fail }).get('gmail');
    } finally {
      await rm(dorkHome, { recursive: true, force: true });
    }
    expectOnlyLine('[CatalogLogoService] could not fetch the logo for gmail', {
      error: 'TypeError',
    });
  });

  it('logs the kind of error when accounts cannot be listed', async () => {
    const provider = new FakeConnectorProvider({ type: 'composio' });
    h.registry.register(provider);
    provider.listAccounts = fail;
    const recheckWay = () => Promise.resolve();
    await new SignInRefresher({ registry: h.registry, ways: { recheckWay } }).refresh();
    expectOnlyLine('[Connectors] Could not list accounts to refresh sign-ins', {
      provider: 'composio',
      error: 'TypeError',
    });
  });

  it('says when listing accounts timed out', async () => {
    const registry = new ConnectorRegistry({ db: h.db, signInRefreshTimeoutMs: 1 });
    const provider = new FakeConnectorProvider({ type: 'composio' });
    registry.register(provider);
    provider.listAccounts = () => new Promise(() => {});
    const recheckWay = () => Promise.resolve();
    await new SignInRefresher({ registry, ways: { recheckWay } }).refresh();
    expectOnlyLine('[Connectors] Could not list accounts to refresh sign-ins', {
      provider: 'composio',
      error: 'ConnectorTimeoutError',
    });
  });

  it('logs the kind of error when a sign-in refresh fails', async () => {
    const recheckWay = () => Promise.resolve();
    await new SignInRefresher({
      registry: { refreshSignIns: fail },
      ways: { recheckWay },
    }).refresh();
    expectOnlyLine('[Connectors] Sign-in refresh failed', { error: 'TypeError' });
  });

  it('logs the kind of error when the apps with levels cannot be listed', async () => {
    const levelConnectionIds = () => {
      throw failure();
    };
    await new LevelFollower({
      reconciliation: { levelConnectionIds, followedSince: () => false, followCatalog: fail },
      appVersion: '0.0.0',
    }).follow();
    expectOnlyLine('[Connectors] Could not list the apps whose access levels follow them', {
      error: 'TypeError',
    });
  });

  it('logs the kind of error when an app cannot be checked for its levels', async () => {
    const levelConnectionIds = () => ['connection-a'];
    await new LevelFollower({
      reconciliation: { levelConnectionIds, followedSince: () => false, followCatalog: fail },
      appVersion: '0.0.0',
    }).follow();
    expectOnlyLine('[Connectors] Could not check an app for its access levels', {
      connectionId: 'connection-a',
      error: 'TypeError',
    });
  });

  it('logs the kind of error when a level change cannot be delivered', async () => {
    const service = { managedAuthority: { deliverAgentGrantReplacement: fail } };
    await ConnectorReconciliationService.prototype['settleFollowed'].call(
      service as never,
      { commandIds: ['command-a'] },
      new AbortController().signal
    );
    expectOnlyLine('[Connectors] Could not deliver a level change yet', {
      commandId: 'command-a',
      error: 'TypeError',
    });
  });
});
