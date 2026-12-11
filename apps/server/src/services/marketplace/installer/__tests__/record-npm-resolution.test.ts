/**
 * DOR-2393: an install records which exact library versions its package
 * steers npm to, fingerprinted from the staged package as it arrived (the
 * same walk as the content hash), so a later update compares against what
 * was shipped rather than what npm wrote into the installed copy.
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { noopLogger } from '@dorkos/shared/logger';
import { readInstallMetadata } from '../../installed-metadata.js';
import { NPM_RESOLUTION_NONE } from '../../lib/npm-resolution.js';
import { recordableContentHash } from '../metadata.js';
import { recordLandedInstall } from '../record-landed-install.js';
import type { InstallResult } from '../../types.js';
import type { StagedPackage } from '../staging.js';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

/** Stage `files`, land them, record the install, and read the record back. */
async function recordedFingerprint(files: Record<string, string>): Promise<string | undefined> {
  const staged = await tempDir('record-res-staged-');
  for (const [rel, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(staged, rel)), { recursive: true });
    await writeFile(path.join(staged, rel), text);
  }
  const dorkHome = await tempDir('record-res-home-');
  const installPath = path.join(dorkHome, 'plugins', 'alpha');
  await mkdir(installPath, { recursive: true });
  const result = {
    ok: true,
    packageName: 'alpha',
    version: '1.0.0',
    type: 'plugin',
    installPath,
    manifest: { name: 'alpha', type: 'plugin', version: '1.0.0' },
    warnings: [],
  } as unknown as InstallResult;
  await recordLandedInstall({
    dorkHome,
    logger: noopLogger,
    projectPath: undefined,
    staged: {
      manifest: result.manifest,
      resolved: { kind: 'local', marketplaceName: 'local' },
    } as unknown as StagedPackage,
    result,
    shippedHash: await recordableContentHash(staged),
    stagedScheduleWarnings: [],
    approvedSkills: undefined,
  });
  return (await readInstallMetadata(installPath))?.npmResolutionFingerprint;
}

describe('an install records what steers npm (DOR-2393)', () => {
  it('records the fingerprint of the shipped lockfile, the same for the same files', async () => {
    const lock = {
      'package.json': '{"name":"alpha"}',
      'package-lock.json': '{"lockfileVersion":3}',
    };
    const first = await recordedFingerprint(lock);

    expect(first).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(first).not.toBe(NPM_RESOLUTION_NONE);
    expect(await recordedFingerprint(lock)).toBe(first);
    expect(
      await recordedFingerprint({ ...lock, 'package-lock.json': '{"lockfileVersion":2}' })
    ).not.toBe(first);
  });

  it('records the fingerprint of none for a package that ships none of them', async () => {
    expect(await recordedFingerprint({ 'package.json': '{"name":"alpha"}' })).toBe(
      NPM_RESOLUTION_NONE
    );
  });
});
