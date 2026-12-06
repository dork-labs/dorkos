/**
 * What `recordLandedInstall` keeps on a package's installed record of the npm
 * audit's warnings (DOR-2395): a finding outlives the install, a
 * could-not-check line belongs to that install's result only.
 */
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { noopLogger } from '@dorkos/shared/logger';
import { INSTALL_METADATA_PATH } from '../../installed-metadata.js';
import { AUDIT_UNAVAILABLE_WARNING, recordableDependencyWarnings } from '../../lib/npm-audit.js';
import { recordLandedInstall } from '../record-landed-install.js';
import type { InstallResult } from '../../types.js';
import type { StagedPackage } from '../staging.js';

let dorkHome: string;

/** The record exactly as written to disk. */
async function written(installPath: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(path.join(installPath, INSTALL_METADATA_PATH), 'utf-8'));
}

const FINDING =
  "npm lists known security problems in 1 of this package's libraries (1 high). Most serious: bad-lib (high).";

/** Record one landed install whose result carries `dependencyWarnings`. */
async function record(dependencyWarnings: string[]): Promise<InstallResult> {
  const installPath = path.join(dorkHome, 'plugins', 'audited');
  await mkdir(installPath, { recursive: true });
  const result = {
    ok: true,
    packageName: 'audited',
    version: '1.0.0',
    type: 'plugin',
    installPath,
    manifest: { name: 'audited', type: 'plugin', version: '1.0.0' },
    warnings: [...dependencyWarnings],
    dependencyWarnings,
  } as unknown as InstallResult;
  const staged = {
    manifest: result.manifest,
    resolved: { kind: 'local', marketplaceName: 'local' },
  } as unknown as StagedPackage;
  await recordLandedInstall({
    dorkHome,
    logger: noopLogger,
    projectPath: undefined,
    staged,
    result,
    shippedHash: {},
    stagedScheduleWarnings: [],
    approvedSkills: undefined,
  });
  return result;
}

describe('recordLandedInstall and npm audit warnings (DOR-2395)', () => {
  beforeEach(async () => {
    dorkHome = await mkdtemp(path.join(os.tmpdir(), 'record-landed-'));
  });
  afterEach(async () => {
    await rm(dorkHome, { recursive: true, force: true });
  });

  it('keeps a finding on the record, and the could-not-check line on the result only', async () => {
    const result = await record([FINDING, AUDIT_UNAVAILABLE_WARNING]);

    expect(result.warnings).toEqual([FINDING, AUDIT_UNAVAILABLE_WARNING]);
    expect((await written(result.installPath)).dependencyWarnings).toEqual([FINDING]);
  });

  it('writes no dependencyWarnings when the could-not-check line is the only one', async () => {
    const result = await record([AUDIT_UNAVAILABLE_WARNING]);

    expect(result.warnings).toEqual([AUDIT_UNAVAILABLE_WARNING]);
    const onDisk = await written(result.installPath);
    expect(onDisk.name).toBe('audited');
    expect(onDisk).not.toHaveProperty('dependencyWarnings');
  });

  it('recordableDependencyWarnings drops only the could-not-check line', () => {
    expect(recordableDependencyWarnings(['a', AUDIT_UNAVAILABLE_WARNING, FINDING])).toEqual([
      'a',
      FINDING,
    ]);
    expect(recordableDependencyWarnings(undefined)).toEqual([]);
  });
});
