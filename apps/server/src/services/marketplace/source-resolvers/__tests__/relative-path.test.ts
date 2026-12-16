/**
 * Tests for the relative-path source resolver, on a real marketplace tree in
 * a temp folder.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { RELATIVE_PATH_SENTINEL_SHA } from '@dorkos/marketplace';
import { relativePathResolver } from '../relative-path.js';
import { PackageNotFoundError } from '../../errors.js';
import { PathEscapeError } from '../../lib/package-paths.js';
import { initBoundary } from '../../../../lib/boundary.js';
import type { FetchPackageOptions } from '../../package-fetcher.js';

const OPTS: FetchPackageOptions = {
  packageName: 'qa-plugin',
  source: { source: 'github', repo: 'dorkos/qa-plugin' },
};

let tmp: string;
let root: string;

beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'relative-path-')));
  root = path.join(tmp, 'marketplaces', 'dorkos-community');
  await fs.mkdir(path.join(root, 'plugins', 'qa'), { recursive: true });
  await initBoundary(path.join(tmp, 'marketplaces'));
});

afterEach(async () => {
  await fs.rm(tmp, { recursive: true, force: true });
});

/** Resolve `rel` in the marketplace tree. */
function resolve(rel: string) {
  return relativePathResolver({ type: 'relative-path', path: rel, marketplaceRoot: root }, OPTS);
}

describe('relativePathResolver', () => {
  it('returns the joined path, the sentinel commit and fromCache when the folder exists', async () => {
    const result = await resolve('plugins/qa');

    expect(result).toEqual({
      path: path.join(root, 'plugins', 'qa'),
      commitSha: RELATIVE_PATH_SENTINEL_SHA,
      fromCache: true,
    });
  });

  it('throws PackageNotFoundError naming the path when the folder does not exist', async () => {
    const missing = resolve('plugins/missing');

    await expect(missing).rejects.toBeInstanceOf(PackageNotFoundError);
    await expect(resolve('plugins/missing')).rejects.toThrow(/plugins\/missing/);
  });

  it('refuses a package folder that is a link out of the directory boundary (DOR-2138)', async () => {
    const elsewhere = path.join(tmp, 'someone-elses-project');
    await fs.mkdir(elsewhere);
    await fs.symlink(elsewhere, path.join(root, 'plugins', 'linked'));

    // The marketplace-folder check (DOR-2642) refuses this link first; the
    // boundary check behind it stays for a marketplace that is itself outside.
    await expect(resolve('plugins/linked')).rejects.toBeInstanceOf(PathEscapeError);
  });

  it('accepts a link that stays inside, and serves the real folder it was checked as', async () => {
    await fs.symlink(path.join(root, 'plugins', 'qa'), path.join(root, 'plugins', 'alias'));

    expect((await resolve('plugins/alias')).path).toBe(path.join(root, 'plugins', 'qa'));
  });
});
