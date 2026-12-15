/**
 * DOR-2394: the install card says whether the package's own npm lockfile pins
 * each library it downloads, or leaves the version to npm at install time.
 * "Pinned" is said only when npm will really use that version, and nothing is
 * said when DorkOS cannot tell.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PluginPackageManifest } from '@dorkos/marketplace';
import { PermissionPreviewBuilder } from '../../preview/permission-preview.js';
import { pinFromLockfile } from '../npm-lockfile.js';
import type { NpmDependency } from '../npm-dependencies.js';

/** An npm v3 lockfile whose `packages` map pins `versions` (name to version). */
function lockfile(versions: Record<string, unknown>): string {
  const packages: Record<string, unknown> = { '': { name: 'sample', version: '1.0.0' } };
  for (const [name, entry] of Object.entries(versions)) {
    packages[`node_modules/${name}`] = typeof entry === 'string' ? { version: entry } : entry;
  }
  return JSON.stringify({ name: 'sample', lockfileVersion: 3, packages });
}

const ZOD: NpmDependency = { name: 'zod', range: '^4.3.6' };

describe('pinFromLockfile', () => {
  let pkg: string;

  beforeEach(async () => {
    pkg = await mkdtemp(join(tmpdir(), 'npm-lockfile-'));
    await writeFile(join(pkg, 'package.json'), JSON.stringify({ dependencies: { zod: '^4.3.6' } }));
  });

  afterEach(async () => {
    await rm(pkg, { recursive: true, force: true });
  });

  it('says nothing pins a library when the package ships no npm lockfile', async () => {
    expect(await pinFromLockfile(pkg, [ZOD])).toEqual([{ ...ZOD, locked: null }]);
  });

  it('does not count a pnpm or yarn lockfile, which npm never reads', async () => {
    await writeFile(join(pkg, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\n");
    await writeFile(join(pkg, 'yarn.lock'), '# yarn lockfile v1\n');

    expect(await pinFromLockfile(pkg, [ZOD])).toEqual([{ ...ZOD, locked: null }]);
  });

  it('gives the exact version a package-lock.json pins inside the declared range', async () => {
    await writeFile(join(pkg, 'package-lock.json'), lockfile({ zod: '4.3.9' }));

    expect(await pinFromLockfile(pkg, [ZOD])).toEqual([{ ...ZOD, locked: '4.3.9' }]);
  });

  it('does not call a library pinned when npm would choose its version anyway', async () => {
    await writeFile(
      join(pkg, 'package-lock.json'),
      lockfile({ zod: '3.22.0', ms: { integrity: 'sha512-x' } })
    );
    const declared: NpmDependency[] = [
      ZOD, // locked outside the range: npm resolves it again
      { name: 'ms', range: '^2.1.0' }, // no version in the entry
      { name: 'left-pad', range: '^1.3.0' }, // not in the lockfile at all
    ];

    const pinned = await pinFromLockfile(pkg, declared);

    expect(pinned.map((dep) => dep.locked)).toEqual([null, null, null]);
  });

  it('pins a scoped library fetched from its own registry tarball', async () => {
    const resolved = 'https://registry.npmjs.org/@acme/tool/-/tool-1.2.3.tgz';
    await writeFile(
      join(pkg, 'package-lock.json'),
      lockfile({ '@acme/tool': { version: '1.2.3', resolved } })
    );
    const tool: NpmDependency = { name: '@acme/tool', range: '^1.2.0' };

    expect(await pinFromLockfile(pkg, [tool])).toEqual([{ ...tool, locked: '1.2.3' }]);
  });

  it.each([
    ['another tarball', { resolved: 'https://registry.npmjs.org/left-pad/-/left-pad-1.3.0.tgz' }],
    ['an older tarball', { resolved: 'https://registry.npmjs.org/zod/-/zod-3.0.0.tgz' }],
    ['a file in the package', { resolved: 'file:vendor/zod.tgz' }],
    ['a git repo', { resolved: 'git+ssh://git@example.com/someone/zod.git#abc123' }],
    ['another library by name', { name: 'left-pad' }],
    ['a link to a folder', { link: true, resolved: 'vendor/zod' }],
  ])(
    'makes no claim when the entry says 4.3.9 but fetches %s',
    async (_what, steer: Record<string, unknown>) => {
      await writeFile(
        join(pkg, 'package-lock.json'),
        lockfile({ zod: { version: '4.3.9', ...steer } })
      );

      expect(await pinFromLockfile(pkg, [ZOD])).toEqual([ZOD]);
    }
  );

  it('makes no claim for a pre-release the range test turns down, which npm may keep', async () => {
    await writeFile(join(pkg, 'package-lock.json'), lockfile({ ms: '3.0.0-canary.1' }));
    const any: NpmDependency = { name: 'ms', range: '*' };

    expect(await pinFromLockfile(pkg, [any])).toEqual([any]);
  });

  it('makes no claim for an exact version nothing pins, which npm cannot vary', async () => {
    const exact: NpmDependency = { name: 'left-pad', range: '1.3.0' };

    expect(await pinFromLockfile(pkg, [exact])).toEqual([exact]);
  });

  it('reads npm-shrinkwrap.json over package-lock.json, as npm does', async () => {
    await writeFile(join(pkg, 'npm-shrinkwrap.json'), lockfile({ zod: '4.3.7' }));
    await writeFile(join(pkg, 'package-lock.json'), lockfile({ zod: '4.3.9' }));

    expect(await pinFromLockfile(pkg, [ZOD])).toEqual([{ ...ZOD, locked: '4.3.7' }]);
  });

  it.each([
    ['is not JSON', '{ not json'],
    ['is the old format with no packages map', JSON.stringify({ lockfileVersion: 1 })],
    ['has a list where the packages map belongs', JSON.stringify({ packages: [] })],
  ])('makes no claim when the lockfile %s', async (_what, text) => {
    await writeFile(join(pkg, 'package-lock.json'), text);

    expect(await pinFromLockfile(pkg, [ZOD])).toEqual([ZOD]);
  });

  it('makes no claim when the lockfile is a link it will not follow', async () => {
    const elsewhere = join(pkg, 'elsewhere.json');
    await writeFile(elsewhere, lockfile({ zod: '4.3.9' }));
    await symlink(elsewhere, join(pkg, 'package-lock.json'));

    expect(await pinFromLockfile(pkg, [ZOD])).toEqual([ZOD]);
  });

  it('makes no claim when overrides or a shipped node_modules steer npm', async () => {
    await writeFile(join(pkg, 'package-lock.json'), lockfile({ zod: '4.3.9' }));
    await writeFile(
      join(pkg, 'package.json'),
      JSON.stringify({ dependencies: { zod: '^4.3.6' }, overrides: { zod: '4.3.7' } })
    );
    expect(await pinFromLockfile(pkg, [ZOD])).toEqual([ZOD]);

    await writeFile(join(pkg, 'package.json'), JSON.stringify({ dependencies: { zod: '^4.3.6' } }));
    await mkdir(join(pkg, 'node_modules', 'zod'), { recursive: true });
    expect(await pinFromLockfile(pkg, [ZOD])).toEqual([ZOD]);
  });

  it('makes no claim for a library declared by a git repo or alias, not a range', async () => {
    const git: NpmDependency = { name: 'zod', range: 'github:someone/zod' };

    expect(await pinFromLockfile(pkg, [git])).toEqual([git]);
  });
});

describe('the install preview carries the lockfile pin (DOR-2394)', () => {
  let dorkHome: string;
  let pkg: string;

  beforeEach(async () => {
    dorkHome = await mkdtemp(join(tmpdir(), 'npm-lockfile-home-'));
    pkg = await mkdtemp(join(tmpdir(), 'npm-lockfile-pkg-'));
  });

  afterEach(async () => {
    await rm(dorkHome, { recursive: true, force: true });
    await rm(pkg, { recursive: true, force: true });
  });

  it('marks each declared library pinned or not', async () => {
    await writeFile(
      join(pkg, 'package.json'),
      JSON.stringify({ dependencies: { zod: '^4.3.6', chalk: '^5.0.0' } })
    );
    await writeFile(join(pkg, 'package-lock.json'), lockfile({ zod: '4.3.9' }));
    const manifest: PluginPackageManifest = {
      schemaVersion: 1,
      name: 'sample',
      version: '1.0.0',
      type: 'plugin',
      description: 'sample test fixture',
      tags: [],
      layers: [],
      requires: [],
      extensions: [],
      schedules: [],
    };
    const builder = new PermissionPreviewBuilder(dorkHome, {
      detect: vi.fn().mockResolvedValue([]),
    });

    const preview = await builder.build(pkg, manifest);

    expect(preview.npmDependencies).toEqual([
      { name: 'zod', range: '^4.3.6', locked: '4.3.9' },
      { name: 'chalk', range: '^5.0.0', locked: null },
    ]);
  });
});
