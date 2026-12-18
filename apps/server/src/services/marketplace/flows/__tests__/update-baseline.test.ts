/**
 * The installed side of an update check (DOR-4852): which files an update
 * adds, changes and removes, and each app on both sides, read only when the
 * installed copy checks clean.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { MARKETPLACE_FILE_LIST_CAP } from '@dorkos/shared/approval-schemas';
import type { InstallIntegrity } from '@dorkos/shared/marketplace-schemas';
import { compareFiles, readInstalledSide } from '../update-baseline.js';

const hex = (c: string) => c.repeat(64);

describe('compareFiles', () => {
  it('sorts each file into added, changed or removed, and leaves npm output out', () => {
    const installed = {
      '.dork/extensions/notes/index.ts': `sha256:${hex('a')}`,
      '.dork/extensions/notes/old.ts': `sha256:${hex('b')}`,
      'README.md': `sha256:${hex('c')}`,
    };
    const staged = [
      { rel: '.dork/extensions/notes/index.ts', sha256: hex('d') },
      { rel: '.dork/extensions/notes/server.ts', sha256: hex('e') },
      { rel: 'README.md', sha256: hex('c') },
      { rel: 'node_modules/dep/index.js', sha256: hex('f') },
    ];
    expect(compareFiles(installed, staged)).toEqual({
      added: ['.dork/extensions/notes/server.ts'],
      changed: ['.dork/extensions/notes/index.ts'],
      removed: ['.dork/extensions/notes/old.ts'],
      more: 0,
    });
  });

  it('leaves out what the install never records: an agent’s identity, apps left out', () => {
    const staged = [
      { rel: '.dork/SOUL.md', sha256: hex('a') },
      { rel: '.dork/extensions/notes/index.ts', sha256: hex('b') },
    ];
    expect(compareFiles({}, staged, { agent: true, omitApps: true }).added).toEqual([]);
  });

  it('shows hidden characters in a path, so it cannot pass for another', () => {
    const staged = [{ rel: 'lib/‮sts.revres', sha256: hex('a') }];
    expect(compareFiles({}, staged).added[0]).not.toContain('‮');
  });

  it('counts what is past the cap instead of dropping it', () => {
    const staged = Array.from({ length: MARKETPLACE_FILE_LIST_CAP + 3 }, (_, i) => ({
      rel: `file-${String(i).padStart(3, '0')}.md`,
      sha256: hex('a'),
    }));
    const files = compareFiles({}, staged);
    expect(files.added).toHaveLength(MARKETPLACE_FILE_LIST_CAP);
    expect(files.more).toBe(3);
  });
});

describe('readInstalledSide', () => {
  let base: string;
  let installed: string;
  let staged: string;

  beforeEach(async () => {
    base = await mkdtemp(path.join(tmpdir(), 'dorkos-update-baseline-'));
    installed = path.join(base, 'installed');
    staged = path.join(base, 'staged');
    for (const root of [installed, staged]) {
      const app = path.join(root, '.dork', 'extensions', 'notes');
      await mkdir(app, { recursive: true });
      await writeFile(
        path.join(app, 'extension.json'),
        JSON.stringify({ id: 'notes', name: 'Notes', version: '1.0.0' })
      );
    }
    await writeFile(
      path.join(installed, '.dork', 'installed-files.json'),
      JSON.stringify({
        version: 1,
        package: { name: 'my-notes', type: 'plugin' },
        ownedPaths: [],
        files: { 'README.md': `sha256:${hex('c')}` },
      })
    );
  });

  afterEach(async () => {
    await rm(base, { recursive: true, force: true });
  });

  const read = (integrity: InstallIntegrity) =>
    readInstalledSide(
      installed,
      staged,
      Promise.resolve({ hash: 'sha256:x', files: [{ rel: 'README.md', sha256: hex('d') }] }),
      Promise.resolve(integrity)
    );

  it('compares both sides when the installed copy checks clean', async () => {
    const side = await read({ status: 'clean', customized: [] });
    expect(side.fileChanges?.changed).toEqual(['README.md']);
    expect(Object.keys(side.appReach?.installed ?? {})).toEqual(['notes']);
  });

  it.each<InstallIntegrity>([
    { status: 'clean', customized: [], truncated: true },
    { status: 'modified', changed: ['README.md'], missing: [], added: [], customized: [] },
  ])('compares nothing with a copy that is not vouched for: %o', async (integrity) => {
    const side = await read(integrity);
    expect(side.appReach).toBeUndefined();
    expect(side.fileChanges).toBeUndefined();
  });
});
