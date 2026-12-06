/**
 * A `git-subdir` package folder is read where it was fetched, for validation
 * and the install card, so it must be its tree or inside it once links are
 * followed (DOR-2642). This pins the update path, `fetchAtCommit`; the
 * install path is pinned in `source-resolvers/__tests__/git.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Logger } from '@dorkos/shared/logger';
import type { MarketplaceCache } from '../cache/marketplace-cache.js';
import type { GitTreeSource } from '../lib/git/git-tree.js';
import { PathEscapeError } from '../lib/package-paths.js';
import { PackageFetcher } from '../package-fetcher.js';

const SHA = 'c'.repeat(40);
const logger = {
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
} as unknown as Logger;

let tmp: string;
let tree: string;
let fetcher: PackageFetcher;

beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'tree-boundary-')));
  tree = path.join(tmp, 'tree');
  await fs.mkdir(path.join(tree, 'plugins', 'real'), { recursive: true });
  await fs.mkdir(path.join(tmp, 'someone-elses-project'));
  await fs.symlink(path.join(tmp, 'someone-elses-project'), path.join(tree, 'plugins', 'linked'));
  // A cache that serves the prepared tree as the fetched commit.
  const cache = {
    getPackage: vi.fn().mockResolvedValue({ path: tree, commitSha: SHA }),
    materializePackage: vi.fn().mockResolvedValue({ path: tree, commitSha: SHA }),
  } as unknown as MarketplaceCache;
  const git = {
    lookup: vi.fn().mockResolvedValue({ kind: 'found', commitSha: SHA, refName: SHA }),
    fetch: vi.fn(),
  } as unknown as GitTreeSource;
  fetcher = new PackageFetcher(cache, git, logger);
});

afterEach(async () => {
  await fs.rm(tmp, { recursive: true, force: true });
});

/** Fetch the package at `subpath` of the tree at the recorded commit. */
function fetchAt(subpath: string) {
  return fetcher.fetchAtCommit({
    packageName: 'pkg',
    sourceKey: { cloneUrl: 'https://github.com/o/mono.git', subpath, ref: 'HEAD' },
    commitSha: SHA,
  });
}

describe('fetchAtCommit and a git-subdir package folder', () => {
  it('serves a package folder inside the fetched tree', async () => {
    expect((await fetchAt('plugins/real')).path).toBe(path.join(tree, 'plugins', 'real'));
  });

  it('refuses a package folder that is a link out of the fetched tree', async () => {
    await expect(fetchAt('plugins/linked')).rejects.toBeInstanceOf(PathEscapeError);
  });
});
