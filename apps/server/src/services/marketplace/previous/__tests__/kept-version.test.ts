/**
 * The versions kept for undo (DOR-4852): only bytes a card bound are kept,
 * an approved update moves current to previous, an undo moves it back and
 * keeps nothing to undo the undo, and a copy that changed on disk is never
 * offered again.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { packageContentHash } from '../../lib/content-hash.js';
import {
  dropKeptVersions,
  isKeptVersionTree,
  keepCurrentVersion,
  keptVersionIsWhole,
  moveKeptVersion,
  readKeptVersion,
} from '../kept-version.js';

let base: string;
let dorkHome: string;
const installPath = '/sample/.dork/plugins/my-notes';

beforeEach(async () => {
  base = await mkdtemp(path.join(tmpdir(), 'dorkos-kept-version-'));
  dorkHome = path.join(base, 'dork');
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

/** A staged tree for `version`. */
async function tree(version: string): Promise<{ dir: string; contentHash: string }> {
  const dir = path.join(base, 'staged', version);
  await mkdir(path.join(dir, '.dork'), { recursive: true });
  await writeFile(path.join(dir, '.dork', 'manifest.json'), JSON.stringify({ version }));
  return { dir, contentHash: await packageContentHash(dir) };
}

const facts = (version: string, contentHash: string) => ({
  name: 'my-notes',
  installPath,
  version,
  contentHash,
  resolved: { kind: 'local' as const, packageName: 'my-notes', localPath: '/sample/my-notes' },
});

/** The version in a slot, or null. */
const versionIn = async (slot: 'current' | 'previous') =>
  (await readKeptVersion(dorkHome, installPath, slot))?.facts.version ?? null;

describe('kept versions', () => {
  it('moves current to previous on an update, and back on an undo, keeping no undo of it', async () => {
    const v1 = await tree('1.0.0');
    const v2 = await tree('1.1.0');
    await keepCurrentVersion(dorkHome, v1.dir, facts('1.0.0', v1.contentHash));
    // An approved update lands.
    await moveKeptVersion(dorkHome, installPath, 'current', 'previous');
    await keepCurrentVersion(dorkHome, v2.dir, facts('1.1.0', v2.contentHash));
    expect([await versionIn('current'), await versionIn('previous')]).toEqual(['1.1.0', '1.0.0']);

    // The undo lands.
    await moveKeptVersion(dorkHome, installPath, 'previous', 'current');
    expect([await versionIn('current'), await versionIn('previous')]).toEqual(['1.0.0', null]);
    expect(
      await keptVersionIsWhole((await readKeptVersion(dorkHome, installPath, 'current'))!)
    ).toBe(true);
  });

  it('refuses to keep a tree that is not the bytes its card bound', async () => {
    const v1 = await tree('1.0.0');
    const other = await tree('9.9.9');
    expect(await keepCurrentVersion(dorkHome, v1.dir, facts('1.0.0', other.contentHash))).toBe(
      false
    );
    expect(await versionIn('current')).toBeNull();
  });

  it('never calls a kept copy whole once its files changed on disk', async () => {
    const v1 = await tree('1.0.0');
    await keepCurrentVersion(dorkHome, v1.dir, facts('1.0.0', v1.contentHash));
    const kept = (await readKeptVersion(dorkHome, installPath, 'current'))!;
    await writeFile(path.join(kept.treePath, 'server.ts'), 'export {};\n');

    expect(await keptVersionIsWhole(kept)).toBe(false);
  });

  it('names only a kept previous tree as one an undo installs from', async () => {
    const v1 = await tree('1.0.0');
    await keepCurrentVersion(dorkHome, v1.dir, facts('1.0.0', v1.contentHash));
    await moveKeptVersion(dorkHome, installPath, 'current', 'previous');
    const previous = (await readKeptVersion(dorkHome, installPath, 'previous'))!;

    expect(isKeptVersionTree(previous.treePath)).toBe(true);
    expect(isKeptVersionTree(v1.dir)).toBe(false);
  });

  it('forgets every kept version of an installation', async () => {
    const v1 = await tree('1.0.0');
    await keepCurrentVersion(dorkHome, v1.dir, facts('1.0.0', v1.contentHash));
    await dropKeptVersions(dorkHome, installPath);
    expect(await versionIn('current')).toBeNull();
  });
});
