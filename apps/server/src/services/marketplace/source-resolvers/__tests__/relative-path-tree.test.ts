/**
 * A relative-path package is read where it sits in its marketplace's folder,
 * so a package folder that is a link must not lead out of it (DOR-2642).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { relativePathResolver } from '../relative-path.js';
import { PathEscapeError } from '../../lib/package-paths.js';
import { initBoundary } from '../../../../lib/boundary.js';

let tmp: string;
let root: string;

beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'relative-path-tree-')));
  root = path.join(tmp, 'mp');
  // The folder is also read only inside the directory boundary (DOR-2138).
  await initBoundary(tmp);
  await fs.mkdir(path.join(root, 'plugins', 'qa'), { recursive: true });
  await fs.mkdir(path.join(tmp, 'another-project'));
  await fs.symlink(path.join(tmp, 'another-project'), path.join(root, 'plugins', 'linked'));
});

afterEach(async () => {
  await fs.rm(tmp, { recursive: true, force: true });
});

/** Resolve `rel` in the marketplace folder. */
const resolve = (rel: string) =>
  relativePathResolver(
    { type: 'relative-path', path: rel, marketplaceRoot: root },
    { packageName: 'qa', source: { source: 'github', repo: 'o/r' } }
  );

describe('relativePathResolver and a linked package folder', () => {
  it('refuses a package folder that is a link out of the marketplace folder', async () => {
    await expect(resolve('plugins/linked')).rejects.toBeInstanceOf(PathEscapeError);
  });

  it('still serves a package folder inside it', async () => {
    await expect(resolve('plugins/qa')).resolves.toMatchObject({
      path: path.join(root, 'plugins', 'qa'),
    });
  });
});
