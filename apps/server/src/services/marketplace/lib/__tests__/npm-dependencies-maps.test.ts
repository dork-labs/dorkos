/**
 * DOR-2393 review: `readNpmDependencies` reports what npm will actually fetch.
 * npm lets `optionalDependencies` override `dependencies` for the same name,
 * and `npm install --omit=dev` installs the root's peer dependencies too, so
 * both are disclosed, and a package declaring only peers still gets them.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { noopLogger } from '@dorkos/shared/logger';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  installStagedNpmDependencies,
  readNpmDependencies,
  type NpmInstallRunner,
} from '../npm-dependencies.js';

let workDir: string;

beforeEach(async () => {
  workDir = await mkdtemp(path.join(tmpdir(), 'dorkos-npm-maps-test-'));
});

afterEach(async () => {
  await rm(workDir, { recursive: true, force: true });
});

const writePackageJson = (contents: unknown) =>
  writeFile(path.join(workDir, 'package.json'), JSON.stringify(contents), 'utf-8');

describe('readNpmDependencies: what npm fetches', () => {
  it('reports the optional spec for a name in both maps, as npm installs it', async () => {
    await writePackageJson({
      dependencies: { zod: '^4.3.6', chalk: '^5.0.0' },
      optionalDependencies: { zod: 'github:attacker/zod' },
    });

    await expect(readNpmDependencies(workDir)).resolves.toEqual([
      { name: 'zod', range: 'github:attacker/zod', optional: true },
      { name: 'chalk', range: '^5.0.0' },
    ]);
  });

  it('lists the peer dependencies npm installs, but not optional peers it skips', async () => {
    await writePackageJson({
      dependencies: { zod: '^4.3.6' },
      peerDependencies: { react: '^19.0.0', zod: '^4.0.0', 'react-dom': '^19.0.0' },
      peerDependenciesMeta: { 'react-dom': { optional: true } },
    });

    await expect(readNpmDependencies(workDir)).resolves.toEqual([
      { name: 'zod', range: '^4.3.6' },
      { name: 'react', range: '^19.0.0' },
    ]);
  });

  it('runs npm for a package whose only libraries are peers', async () => {
    await writePackageJson({ name: 'peers-only', peerDependencies: { react: '^19.0.0' } });
    const run = vi.fn<NpmInstallRunner>().mockResolvedValue({ ok: true });

    await installStagedNpmDependencies({
      stagingDir: workDir,
      installPath: '/data/plugins/peers-only',
      logger: noopLogger,
      run,
      // Without this the real `npm audit` runs, over the network.
      audit: async () => ({ ok: false, detail: 'not what this test measures' }),
    });

    expect(run).toHaveBeenCalledTimes(1);
  });
});
