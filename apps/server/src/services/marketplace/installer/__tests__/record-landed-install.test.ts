/**
 * What `recordLandedInstall` keeps on a package's installed record of the npm
 * audit's warnings (DOR-2395): a finding outlives the install, a
 * could-not-check line belongs to that install's result only.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { noopLogger } from '@dorkos/shared/logger';

vi.mock('../../installed-metadata.js', () => ({ writeInstallMetadata: vi.fn() }));
vi.mock('../../lib/schedules/materialize-schedules.js', () => ({
  materializePackageSchedules: vi.fn().mockResolvedValue({ warnings: [], generatedPaths: [] }),
}));

import { writeInstallMetadata } from '../../installed-metadata.js';
import { AUDIT_UNAVAILABLE_WARNING, recordableDependencyWarnings } from '../../lib/npm-audit.js';
import { recordLandedInstall } from '../record-landed-install.js';
import type { InstallResult } from '../../types.js';
import type { StagedPackage } from '../staging.js';

const FINDING =
  "npm lists known security problems in 1 of this package's libraries (1 high). Most serious: bad-lib (high).";

/** Record one landed install whose result carries `dependencyWarnings`. */
async function record(dependencyWarnings: string[]): Promise<InstallResult> {
  const result = {
    ok: true,
    packageName: 'audited',
    version: '1.0.0',
    type: 'plugin',
    installPath: '/fake/dorkhome/plugins/audited',
    manifest: { name: 'audited', type: 'plugin', version: '1.0.0' },
    warnings: [...dependencyWarnings],
    dependencyWarnings,
  } as unknown as InstallResult;
  const staged = {
    manifest: result.manifest,
    resolved: { kind: 'local', marketplaceName: 'local' },
  } as unknown as StagedPackage;
  await recordLandedInstall({
    dorkHome: '/fake/dorkhome',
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
  beforeEach(() => vi.mocked(writeInstallMetadata).mockClear());

  it('keeps a finding on the record, and the could-not-check line on the result only', async () => {
    const result = await record([FINDING, AUDIT_UNAVAILABLE_WARNING]);

    expect(result.warnings).toEqual([FINDING, AUDIT_UNAVAILABLE_WARNING]);
    const [, written] = vi.mocked(writeInstallMetadata).mock.calls[0]!;
    expect(written.dependencyWarnings).toEqual([FINDING]);
  });

  it('writes no dependencyWarnings when the could-not-check line is the only one', async () => {
    const result = await record([AUDIT_UNAVAILABLE_WARNING]);

    expect(result.warnings).toEqual([AUDIT_UNAVAILABLE_WARNING]);
    const [, written] = vi.mocked(writeInstallMetadata).mock.calls[0]!;
    expect(written).not.toHaveProperty('dependencyWarnings');
  });

  it('recordableDependencyWarnings drops only the could-not-check line', () => {
    expect(recordableDependencyWarnings(['a', AUDIT_UNAVAILABLE_WARNING, FINDING])).toEqual([
      'a',
      FINDING,
    ]);
    expect(recordableDependencyWarnings(undefined)).toEqual([]);
  });
});
