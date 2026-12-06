/**
 * DOR-2393: the reinstalls a person is asked about carry the new version's npm
 * libraries, and the installed copy's only when its files still match their
 * record, the same rule as what it runs: a tampered copy must never make a
 * new library look old.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  applyApprovedUpdates,
  type ApprovableUpdate,
  type InstalledUpdatesDeps,
} from '../update-installed.js';

const verifyInstall = vi.hoisted(() => vi.fn());
vi.mock('../../lib/integrity/verify-install.js', () => ({ verifyInstall }));

const NOTHING = {
  hooks: [],
  schedules: [],
  mcpServers: [],
  lspServers: [],
  monitors: [],
  executables: [],
  skillTools: [],
  skillCommands: [],
};

describe('applyApprovedUpdates: npm libraries (DOR-2393)', () => {
  let dorkHome: string;
  let deps: InstalledUpdatesDeps;

  beforeEach(async () => {
    dorkHome = await mkdtemp(path.join(tmpdir(), 'update-installed-npm-'));
    const alpha = path.join(dorkHome, 'plugins', 'alpha');
    await mkdir(path.join(alpha, '.dork'), { recursive: true });
    await writeFile(
      path.join(alpha, '.dork', 'manifest.json'),
      JSON.stringify({ schemaVersion: 1, type: 'plugin', name: 'alpha', version: '1.0.0' })
    );
    deps = {
      dorkHome,
      updateFlow: {
        planInstallations: vi.fn(async () => ({
          checks: [
            {
              packageName: 'alpha',
              installPath: alpha,
              type: 'plugin',
              scope: 'global',
              status: 'update-available',
              installedVersion: '1.0.0',
              latestVersion: '2.0.0',
              disclosed: NOTHING,
              installedDisclosed: NOTHING,
              contentHash: 'sha256:a',
              npmDependencies: [{ name: 'zod', range: '^4.1.0' }],
              installedNpmDependencies: [{ name: 'zod', range: '^4.0.0' }],
            },
          ],
          steps: [],
        })),
        applyPlan: vi.fn(async () => ({ checks: [] })),
      } as unknown as InstalledUpdatesDeps['updateFlow'],
      onPluginsChanged: vi.fn(),
    };
  });

  afterEach(async () => {
    verifyInstall.mockReset();
    await rm(dorkHome, { recursive: true, force: true });
  });

  /** The reinstalls the gate was asked about. */
  async function asked(): Promise<ApprovableUpdate[]> {
    let seen: ApprovableUpdate[] = [];
    await applyApprovedUpdates(deps, {}, async (updates) => {
      seen = updates;
      return 'stop';
    });
    return seen;
  }

  it('carries both lists when the installed copy is still what was installed', async () => {
    verifyInstall.mockResolvedValue({ status: 'clean', customized: [] });

    const [update] = await asked();

    expect(update).toMatchObject({
      npmDependencies: [{ name: 'zod', range: '^4.1.0' }],
      installedNpmDependencies: [{ name: 'zod', range: '^4.0.0' }],
    });
  });

  it("leaves the installed list out when the copy's files changed", async () => {
    verifyInstall.mockResolvedValue({ status: 'modified', changed: ['package.json'], missing: [] });

    const [update] = await asked();

    expect(update!.npmDependencies).toEqual([{ name: 'zod', range: '^4.1.0' }]);
    expect(update).not.toHaveProperty('installedNpmDependencies');
  });
});
