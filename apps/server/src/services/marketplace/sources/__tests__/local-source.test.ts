/**
 * A `file://` marketplace source is read only inside the directory boundary
 * (DOR-2138), like a `file://` package install. The personal marketplace, in
 * the data folder, is always read, but only as its own real folder.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Logger } from '@dorkos/shared/logger';
import { BoundaryError, initBoundary } from '../../../../lib/boundary.js';
import type { MarketplaceCache } from '../../cache/marketplace-cache.js';
import type { GitTreeSource } from '../../lib/git/git-tree.js';
import { PackageFetcher } from '../../package-fetcher.js';
import type { MarketplaceSource } from '../../types.js';

const LISTING = JSON.stringify({ name: 'mp', owner: { name: 'Test Owner' }, plugins: [] });
const SIDECAR = JSON.stringify({ schemaVersion: 1, plugins: {} });

const logger = {
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
} as unknown as Logger;

let tmp: string;
let inside: string;
let outside: string;
let dorkHome: string;
let fetcher: PackageFetcher;

/** Write a marketplace folder with a listing and a sidecar. */
async function writeMarketplace(dir: string): Promise<void> {
  await fs.mkdir(path.join(dir, '.claude-plugin'), { recursive: true });
  await fs.writeFile(path.join(dir, 'marketplace.json'), LISTING);
  await fs.writeFile(path.join(dir, '.claude-plugin', 'dorkos.json'), SIDECAR);
}

/** A `file://` source named `name` for `dir`. */
function source(dir: string, name = 'mp'): MarketplaceSource {
  return { name, source: pathToFileURL(dir).href, enabled: true, addedAt: '2026-01-01T00:00:00Z' };
}

beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'local-source-')));
  inside = path.join(tmp, 'boundary', 'mp');
  outside = path.join(tmp, 'elsewhere', 'mp');
  dorkHome = path.join(tmp, 'data');
  await writeMarketplace(inside);
  await writeMarketplace(outside);
  await initBoundary(path.join(tmp, 'boundary'));
  vi.stubEnv('DORK_HOME', dorkHome);
  const cache = {
    writeMarketplace: vi.fn(),
    writeFetchStatus: vi.fn(),
  } as unknown as MarketplaceCache;
  fetcher = new PackageFetcher(cache, {} as GitTreeSource, logger);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await fs.rm(tmp, { recursive: true, force: true });
});

describe('a file:// marketplace source and the directory boundary', () => {
  it('reads the listing and the sidecar of a folder inside the boundary', async () => {
    expect((await fetcher.fetchMarketplaceJson(source(inside))).name).toBe('mp');
    expect(await fetcher.fetchDorkosSidecar(source(inside))).not.toBeNull();
  });

  it('refuses the listing of a folder outside it, and reads no sidecar there', async () => {
    await expect(fetcher.fetchMarketplaceJson(source(outside))).rejects.toBeInstanceOf(
      BoundaryError
    );
    expect(await fetcher.fetchDorkosSidecar(source(outside))).toBeNull();
  });

  it('refuses a folder inside it that is a link out of it', async () => {
    const link = path.join(tmp, 'boundary', 'linked');
    await fs.symlink(outside, link);

    await expect(fetcher.fetchMarketplaceJson(source(link))).rejects.toBeInstanceOf(BoundaryError);
    expect(await fetcher.fetchDorkosSidecar(source(link))).toBeNull();
  });

  it('always reads the personal marketplace, which sits in the data folder', async () => {
    const personal = path.join(dorkHome, 'personal-marketplace');
    await writeMarketplace(personal);

    expect((await fetcher.fetchMarketplaceJson(source(personal, 'personal'))).name).toBe('mp');
    expect(await fetcher.fetchDorkosSidecar(source(personal, 'personal'))).not.toBeNull();
  });

  it('never takes a link in the personal marketplace’s place for it', async () => {
    await fs.mkdir(dorkHome, { recursive: true });
    const personal = path.join(dorkHome, 'personal-marketplace');
    await fs.symlink(outside, personal);

    await expect(fetcher.fetchMarketplaceJson(source(personal, 'personal'))).rejects.toBeInstanceOf(
      BoundaryError
    );
    expect(await fetcher.fetchDorkosSidecar(source(personal, 'personal'))).toBeNull();
  });

  it('tells a missing dorkos.json from one it cannot read (DOR-3069)', async () => {
    // Purpose: the update check keeps the last known security fixes only when
    // the sidecar couldn't be read, never when the marketplace has none.
    const sidecar = path.join(inside, '.claude-plugin', 'dorkos.json');
    expect((await fetcher.readDorkosSidecar(source(inside))).kind).toBe('found');
    await fs.writeFile(sidecar, '{ not json');
    expect((await fetcher.readDorkosSidecar(source(inside))).kind).toBe('unreadable');
    await fs.rm(sidecar);
    expect((await fetcher.readDorkosSidecar(source(inside))).kind).toBe('absent');
  });

  it('says why in plain words, naming no folder', async () => {
    await expect(fetcher.fetchMarketplaceJson(source(outside))).rejects.toThrow(
      'DorkOS may not read that folder. Move it inside the folders DorkOS may use.'
    );
  });

  it('reads no file through a link inside a folder it may read', async () => {
    const secret = path.join(tmp, 'elsewhere', 'secret.json');
    await fs.writeFile(secret, LISTING);
    await fs.rm(path.join(inside, 'marketplace.json'));
    await fs.symlink(secret, path.join(inside, 'marketplace.json'));
    await fs.rm(path.join(inside, '.claude-plugin', 'dorkos.json'));
    await fs.symlink(secret, path.join(inside, '.claude-plugin', 'dorkos.json'));

    await expect(fetcher.fetchMarketplaceJson(source(inside))).rejects.toThrow("couldn't be read");
    expect(await fetcher.fetchDorkosSidecar(source(inside))).toBeNull();
  });
});
