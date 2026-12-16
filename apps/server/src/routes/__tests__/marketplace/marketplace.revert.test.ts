/**
 * @vitest-environment node
 *
 * A person's "Undo update" (DOR-4852): the installed list offers the earlier
 * version DorkOS kept, and `marketplace.revert_update` puts back exactly that
 * version, for the person only.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { join } from 'node:path';
import { packageContentHash } from '../../../services/marketplace/lib/content-hash.js';
import { RevertRefusedError } from '../../../services/marketplace/previous/revert-checks.js';
import {
  keepCurrentVersion,
  moveKeptVersion,
} from '../../../services/marketplace/previous/kept-version.js';
import {
  buildEmptyPermissionPreview,
  buildSampleInstallResult,
  buildSamplePluginManifest,
  tempDir,
  useMarketplaceRoutes,
  writePackageManifest,
} from './marketplace.fixtures.js';

const h = useMarketplaceRoutes();

const root = () => join(h.dorkHome, 'plugins', 'sample-plugin');
let earlierHash: string;

/** Keep `1.0.0` as the version before the installed one, as an approved update leaves it. */
async function keepEarlierVersion(): Promise<string> {
  const tree = tempDir('kept-earlier-');
  writePackageManifest(tree, { ...buildSamplePluginManifest(), version: '1.0.0' });
  const contentHash = await packageContentHash(tree);
  const kept = await keepCurrentVersion(h.dorkHome, tree, {
    name: 'sample-plugin',
    installPath: root(),
    version: '1.0.0',
    contentHash,
    resolved: { kind: 'marketplace', packageName: 'sample-plugin' },
  });
  expect(kept).toBe(true);
  await moveKeptVersion(h.dorkHome, root(), 'current', 'previous');
  return contentHash;
}

const undo = (body: object) => h.post('/packages/sample-plugin/reversal', body);

beforeEach(async () => {
  writePackageManifest(root(), { ...buildSamplePluginManifest(), version: '2.0.0' });
  earlierHash = await keepEarlierVersion();
  Object.assign(h.installer, {
    previewRevert: async () => ({
      version: '1.0.0',
      contentHash: earlierHash,
      preview: buildEmptyPermissionPreview(),
    }),
    revert: async () => ({ ...buildSampleInstallResult(), installPath: root() }),
  });
});

describe('the installed list', () => {
  it('offers the earlier version DorkOS kept, and nothing where none is kept', async () => {
    writePackageManifest(join(h.dorkHome, 'plugins', 'other-plugin'), {
      ...buildSamplePluginManifest(),
      name: 'other-plugin',
    });

    const res = await h.get('/installed');

    const byName = new Map(
      (res.body.packages as { name: string; undo?: unknown }[]).map((p) => [p.name, p.undo])
    );
    expect(byName.get('sample-plugin')).toEqual({ version: '1.0.0', contentHash: earlierHash });
    expect(byName.get('other-plugin')).toBeUndefined();
  });
});

describe('POST /packages/:name/reversal', () => {
  it('puts back the version the list showed, and records the person’s yes', async () => {
    const res = await undo({ installPath: root(), version: '1.0.0', contentHash: earlierHash });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ packageName: 'sample-plugin', version: '1.0.0', warnings: [] });
    expect(h.consent.settle).toHaveBeenCalledWith(
      { installPath: root(), type: 'plugin', global: true },
      expect.objectContaining({ contentHash: earlierHash })
    );
  });

  it('refuses an agent: undo is the person’s, an agent asks on a card', async () => {
    h.agentHeader = 'agent-token';

    const res = await undo({ installPath: root(), version: '1.0.0', contentHash: earlierHash });

    h.agentHeader = undefined;
    expect(res.status).toBe(403);
    expect(h.consent.settle).not.toHaveBeenCalled();
  });

  it('refuses an earlier version other than the one the list showed', async () => {
    const res = await undo({
      installPath: root(),
      version: '1.0.0',
      contentHash: `sha256:${'0'.repeat(64)}`,
    });

    expect(res.status).toBe(412);
    expect(h.consent.settle).not.toHaveBeenCalled();
  });

  it('refuses a version other than the one the list showed', async () => {
    const res = await undo({ installPath: root(), version: '0.9.0', contentHash: earlierHash });

    expect(res.status).toBe(412);
    expect(h.consent.settle).not.toHaveBeenCalled();
  });

  it('refuses when nothing earlier is kept', async () => {
    Object.assign(h.installer, {
      previewRevert: async () => {
        throw new RevertRefusedError('sample-plugin', 'there is no earlier version to go back to');
      },
    });

    const res = await undo({ installPath: root(), version: '1.0.0', contentHash: earlierHash });

    expect(res.status).toBe(409);
    expect(h.consent.settle).not.toHaveBeenCalled();
  });

  it('refuses when the installation there is another package', async () => {
    const res = await h.post('/packages/other-plugin/reversal', {
      installPath: root(),
      version: '1.0.0',
      contentHash: earlierHash,
    });

    expect(res.status).toBe(404);
    expect(h.consent.settle).not.toHaveBeenCalled();
  });
});
