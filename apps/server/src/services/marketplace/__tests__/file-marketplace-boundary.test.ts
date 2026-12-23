/**
 * Installing from a `file://` marketplace reads the package where it is, from
 * the CACHED listing, so the listing's own boundary check never runs then
 * (DOR-2138). A source outside the directory boundary, cached before the rule
 * or before the boundary was narrowed, must not install or preview from there.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cp, mkdir, mkdtemp, realpath, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { BoundaryError, initBoundary } from '../../../lib/boundary.js';
import { PathEscapeError } from '../lib/package-paths.js';
import { MarketplaceCache } from '../cache/marketplace-cache.js';
import { MarketplaceSourceManager } from '../sources/marketplace-source-manager.js';
import { buildInstallerForTests } from './installer-harness.js';

const VALID_PLUGIN = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'fixtures',
  'valid-plugin'
);

let tmp: string;
let dorkHome: string;
let boundary: string;

/** A marketplace folder holding `valid-plugin`, added as a source and cached as listed. */
async function marketplaceAt(folder: string, name: string): Promise<void> {
  await cp(VALID_PLUGIN, path.join(folder, 'plugins', 'valid-plugin'), { recursive: true });
  await new MarketplaceSourceManager(dorkHome).add({ name, source: pathToFileURL(folder).href });
  await new MarketplaceCache(dorkHome).writeMarketplace(name, {
    name,
    owner: { name: 'Test Owner' },
    plugins: [{ name: 'valid-plugin', source: './plugins/valid-plugin' }],
  } as never);
}

beforeEach(async () => {
  tmp = await realpath(await mkdtemp(path.join(tmpdir(), 'file-mp-boundary-')));
  dorkHome = path.join(tmp, 'data');
  boundary = path.join(tmp, 'boundary');
  await mkdir(path.join(dorkHome, 'plugins'), { recursive: true });
  await mkdir(boundary, { recursive: true });
  await initBoundary(boundary);
});

afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

describe('a package from a file:// marketplace and the directory boundary', () => {
  it('refuses to preview or install from a cached source outside the boundary', async () => {
    await marketplaceAt(path.join(tmp, 'elsewhere'), 'far');
    const { installer } = buildInstallerForTests(dorkHome);

    const req = { name: 'valid-plugin', marketplace: 'far' };
    await expect(installer.preview(req)).rejects.toBeInstanceOf(BoundaryError);
    await expect(installer.install(req)).rejects.toBeInstanceOf(BoundaryError);
  });

  it('answers a cached source outside the boundary the same way when the package is gone', async () => {
    const far = path.join(tmp, 'elsewhere');
    await marketplaceAt(far, 'far');
    await rm(path.join(far, 'plugins', 'valid-plugin'), { recursive: true });
    const { installer } = buildInstallerForTests(dorkHome);

    const refusal = await installer
      .preview({ name: 'valid-plugin', marketplace: 'far' })
      .catch((err: unknown) => err);

    expect(refusal).toBeInstanceOf(BoundaryError);
    expect(String((refusal as Error).message)).not.toContain(far);
  });

  it('refuses a package folder inside the boundary that is a link out of it', async () => {
    await marketplaceAt(path.join(boundary, 'mp'), 'near');
    const elsewhere = path.join(tmp, 'elsewhere-plugin');
    await cp(VALID_PLUGIN, elsewhere, { recursive: true });
    await rm(path.join(boundary, 'mp', 'plugins', 'valid-plugin'), { recursive: true });
    await symlink(elsewhere, path.join(boundary, 'mp', 'plugins', 'valid-plugin'));
    const { installer } = buildInstallerForTests(dorkHome);

    await expect(
      installer.preview({ name: 'valid-plugin', marketplace: 'near' })
      // The marketplace-folder check (DOR-2642) refuses this link first.
    ).rejects.toBeInstanceOf(PathEscapeError);
  });

  it('still previews from a source inside the boundary', async () => {
    await marketplaceAt(path.join(boundary, 'mp'), 'near');
    const { installer } = buildInstallerForTests(dorkHome);

    const preview = await installer.preview({ name: 'valid-plugin', marketplace: 'near' });

    expect(preview.manifest.name).toBe('valid-plugin');
  });
});
