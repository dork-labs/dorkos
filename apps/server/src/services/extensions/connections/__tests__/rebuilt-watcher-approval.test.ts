/**
 * P27 (spec `one-wake-and-watchers` §10.5, step O4): a watcher an agent built
 * reads a connected app only on the exact files a person approved. A rebuild
 * loses its reads until a person approves the new files, and its refusal
 * names the app in plain words. Real migrated database, the real approval
 * store, reader and decide page; only the connected app is faked. Made-up
 * names only.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ExtensionRecord } from '@dorkos/extension-api';
import {
  connections,
  connectorOperationRevisions,
  connectorProviderInstances,
  eq,
  type Db,
} from '@dorkos/db';
import {
  ConnectorProviderInstanceIdSchema,
  type ConnectorProviderExecuteCommand,
} from '@dorkos/shared/connector-schemas';
import { FakeConnectorProvider } from '@dorkos/test-utils';
import { createTestDb } from '@dorkos/test-utils/db';
import type { ExtensionApprovedSource } from '@dorkos/shared/config-schema';
import { ConnectorRegistry } from '../../../connectors/registry.js';
import { ConnectorUsageStore } from '../../../connectors/execution/usage-store.js';
import { ExtensionConnectionApprovalStore } from '../../../connectors/extensions/extension-connection-approvals.js';
import { ExtensionConnectionReader } from '../../../connectors/extensions/extension-connection-reader.js';
import { setExtensionConnectionServices } from '../../../connectors/extensions/extension-connections-seam.js';
import { MiniAppAccess } from '../../../connectors/extensions/mini-app-access.js';
import { decidePage } from '../../../../routes/mini-app-access-page-assets.js';
import { approvalFor } from '../../pin/extension-content-pin.js';
import { installOf, isolatedConnectionsFor } from '../extension-connections-ctx.js';

const NOW = '2026-12-01T09:00:00.000Z';
const ID = 'build-watcher';
const LIST = 'GITHUB_LIST_PULL_REQUESTS';
const CHANGED = 'Build Watcher changed. Approve it again in Settings to keep watching.';
const PER_BUILD = 'Approve this version. A rebuilt version asks again.';

describe('P27: an agent-built watcher, approved, then rebuilt', () => {
  let tmp: string;
  let folder: string;
  let db: Db;
  let approvals: ExtensionConnectionApprovalStore;
  let reads: number;
  /** `config.extensions` as the server holds it, edited by each step. */
  let config: { approvedToRun: string[]; approvedSources: Record<string, ExtensionApprovedSource> };
  /** The copy as DorkOS discovered it; a rebuild changes its files. */
  let record: ExtensionRecord;

  beforeEach(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rebuilt-watcher-')));
    folder = path.join(tmp, ID);
    fs.mkdirSync(folder);
    db = createTestDb();
    reads = 0;
    const provider = new FakeConnectorProvider({
      instanceId: ConnectorProviderInstanceIdSchema.parse('provider-a'),
      type: 'fake',
    });
    // The connected app answers every read that reaches it.
    Object.defineProperty(provider, 'execute', {
      value: async (command: ConnectorProviderExecuteCommand) => {
        if (!(await command.authorizeDispatch())) {
          return { status: 'error', code: 'AUTHORITY_CHANGED_BEFORE_DISPATCH', message: '' };
        }
        reads += 1;
        return { status: 'success', data: { pulls: [] } };
      },
    });
    const registry = new ConnectorRegistry({ db });
    registry.register(provider);
    db.update(connectorProviderInstances)
      .set({
        mode: 'byo',
        ownerKind: 'local_install',
        ownerId: 'install-a',
        executionConfigDigest: 'material-a',
        executionConfigGeneration: 1,
      })
      .where(eq(connectorProviderInstances.id, provider.instanceId))
      .run();
    db.insert(connections)
      .values({
        id: 'github-work',
        providerInstanceId: provider.instanceId,
        externalAccountRef: 'account-ref',
        toolkit: 'github',
        label: 'Work GitHub',
        status: 'active',
        lifecycleState: 'connected',
        enabled: true,
        grantReconciliationStatus: 'ready',
        createdAt: NOW,
        updatedAt: NOW,
      })
      .run();
    db.insert(connectorOperationRevisions)
      .values({
        id: 'rev-list',
        providerInstanceId: provider.instanceId,
        toolkit: 'github',
        operationSlug: LIST,
        toolkitVersion: '1',
        schemaHash: 'h',
        capabilityClassification: 'read',
        retryPolicy: 'never',
        inputSchemaJson: '{"type":"object"}',
        discoveredAt: NOW,
      })
      .run();
    approvals = new ExtensionConnectionApprovalStore(db, () => new Date(NOW));
    setExtensionConnectionServices({
      db,
      approvals,
      reader: new ExtensionConnectionReader(db, registry, approvals, new ConnectorUsageStore(db)),
    });
    record = {
      id: ID,
      scope: 'global',
      origin: 'user',
      path: folder,
      status: 'active',
      currentDigest: 'sha256:build-1',
      manifest: {
        id: ID,
        name: 'Build Watcher',
        version: '0.1.0',
        serverCapabilities: {
          serverEntry: './server.ts',
          runtime: 'subprocess',
          connections: [{ service: 'github', access: 'read', operations: [LIST] }],
        },
      },
    } as unknown as ExtensionRecord;
    // create_extension's own pin: DorkOS wrote it, so no person's yes.
    config = {
      approvedToRun: [ID],
      approvedSources: {
        [ID]: {
          ...approvalFor(copy(), { digest: 'sha256:build-1' })!,
          autoApprovedBy: 'create_extension',
        },
      },
    };
  });

  afterEach(() => {
    setExtensionConnectionServices(undefined);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  /** The copy as the pin writers take it. */
  const copy = () => ({ ...record, realPath: folder }) as never;

  /** A person approves the files the copy holds now (`approveToRun`). */
  const personApproves = () => {
    config.approvedSources[ID] = approvalFor(copy(), {
      digest: record.currentDigest!,
      byPerson: true,
    })!;
  };

  /** The decide page a person opens from Connections, and their Allow on it. */
  const access = () =>
    new MiniAppAccess({
      db,
      approvals,
      extensions: () => [record],
      installOf: (rec) => installOf(rec, config, () => false),
    });
  const allowOnDecidePage = () => {
    const request = access().describe(ID, 'github');
    expect(request?.perBuild).toBe(true);
    expect(decidePage(request!, 'token-1')).toContain(PER_BUILD);
    access().approve({
      extensionId: ID,
      service: 'github',
      connectionId: 'github-work',
      filesDigest: request!.filesDigest,
      approvedBy: 'local',
    });
  };

  /** The agent rebuilds it; DorkOS re-pins its own copy to the new files, as its own pin. */
  const rebuild = (digest: string) => {
    record.currentDigest = digest;
    config.approvedSources[ID] = {
      ...config.approvedSources[ID]!,
      digest,
      autoApprovedBy: 'create_extension',
    };
  };

  /** Start the copy isolated, as its host does, with sqlite refused. */
  const start = () => {
    const wired = isolatedConnectionsFor(record, () => config as never);
    wired.attach({ sqliteRefused: true });
    return wired.api!;
  };

  it('reads on the approved build, is refused after a rebuild, and reads again once a person approves it', async () => {
    // No person's yes yet: the decide page has nothing to offer.
    expect(access().describe(ID, 'github')).toBeUndefined();

    personApproves();
    allowOnDecidePage();
    const running = start();
    await expect(running.read(LIST, {})).resolves.toMatchObject({ status: 'success' });
    expect(reads).toBe(1);

    rebuild('sha256:build-2');

    // While it still runs, and again after the restart the rebuild brings.
    const refusal = { code: 'EXTENSION_CONNECTION_NOT_ALLOWED', message: CHANGED };
    await expect(running.read(LIST, {})).rejects.toMatchObject(refusal);
    const restarted = start();
    await expect(restarted.read(LIST, {})).rejects.toMatchObject(refusal);
    await expect(restarted.status()).resolves.toEqual([{ service: 'github', granted: false }]);
    // The restart took the old yes back, so a new build must be allowed afresh.
    expect(approvals.liveApprovalsOf(ID)).toEqual([]);
    expect(access().describe(ID, 'github')).toBeUndefined();
    expect(reads).toBe(1);

    personApproves();
    await expect(restarted.read(LIST, {})).rejects.toMatchObject({
      code: 'EXTENSION_CONNECTION_NOT_GRANTED',
    });
    allowOnDecidePage();
    await expect(restarted.read(LIST, {})).resolves.toMatchObject({ status: 'success' });
    expect(reads).toBe(2);

    // A second rebuild asks again: one yes never covers the next build.
    rebuild('sha256:build-3');
    await expect(restarted.read(LIST, {})).rejects.toMatchObject(refusal);
    await expect(start().read(LIST, {})).rejects.toMatchObject(refusal);
    expect(reads).toBe(2);
  });

  it('a rebuild still running on a live yes is refused in the same words', async () => {
    personApproves();
    allowOnDecidePage();
    const running = start();
    // A person approved the new files to run, but not yet to read the app.
    record.currentDigest = 'sha256:build-2';
    personApproves();
    await expect(running.read(LIST, {})).rejects.toMatchObject({
      code: 'EXTENSION_CONNECTION_NOT_GRANTED',
      message: CHANGED,
    });
    expect(reads).toBe(0);
  });

  it('names no digest, path or id in the refusal', async () => {
    personApproves();
    allowOnDecidePage();
    const running = start();
    record.currentDigest = 'sha256:build-2';
    const error = await running.read(LIST, {}).catch((err: Error) => err);
    expect(error).toBeInstanceOf(Error);
    const message = (error as Error).message;
    expect(message).toBe(CHANGED);
    for (const leak of ['sha256', 'build-1', 'build-2', folder, ID]) {
      expect(message).not.toContain(leak);
    }
  });

  // Approving again can't help these copies, so their refusal never asks for it.
  it.each([
    ['a dev-link copy', () => ({ devLink: { path: folder } })],
    ['a path-trust copy', () => ({})],
  ])('%s with a yes left from old files is never told to approve again', async (_, extra) => {
    personApproves();
    record = { ...record, ...extra(), currentDigest: 'sha256:build-2' } as ExtensionRecord;
    const { digest: _old, ...pathTrust } = config.approvedSources[ID]!;
    if (!record.devLink) config.approvedSources[ID] = { ...pathTrust, authorHome: tmp };
    const error = await start()
      .read(LIST, {})
      .catch((err: Error) => err);
    expect(error).toMatchObject({ code: 'EXTENSION_CONNECTION_NOT_ALLOWED' });
    expect((error as Error).message).not.toContain('Approve it again');
    expect(reads).toBe(0);
  });
});
