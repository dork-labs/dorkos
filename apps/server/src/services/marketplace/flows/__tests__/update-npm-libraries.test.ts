/**
 * DOR-2393: an update check names the npm libraries the new version downloads
 * and the ones the installed copy declares, so every confirm step can say
 * which library is new. Shown, never bound: the content hash already binds
 * the new version's `package.json`.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { MarketplaceJson } from '@dorkos/marketplace';
import { UpdateFlow } from '../update.js';
import type { InstallerLike, UpdateFlowDeps } from '../update-types.js';
import { scanInstallationRecords } from '../../installed-scanner.js';
import type { InstallRequest, PermissionPreview } from '../../types.js';

// The installed copy's integrity decides whether its package.json is trusted;
// the flow is handed this fake through its deps.
const verifyInstall = vi.fn();

const dirs: string[] = [];
const CLEAN = { status: 'clean', customized: [] };
afterEach(async () => {
  verifyInstall.mockReset();
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

function emptyPreview(overrides: Partial<PermissionPreview> = {}): PermissionPreview {
  return {
    fileChanges: [],
    extensions: [],
    hooks: [],
    unreadableHooks: [],
    mcpServers: [],
    lspServers: [],
    monitors: [],
    executables: [],
    skillTools: [],
    skillCommands: [],
    skippedLinks: [],
    unreadableDeclarations: [],
    schedules: [],
    secrets: [],
    npmDependencies: [],
    externalHosts: [],
    requires: [],
    conflicts: [],
    ...overrides,
  };
}

/** One global plugin `alpha` at 1.0.0, offered 2.0.0, whose new version is `preview`. */
async function setup(preview: PermissionPreview, installedPackageJson?: unknown) {
  const dorkHome = await tempDir('update-npm-home-');
  const staged = await tempDir('update-npm-staged-');
  const installRoot = path.join(dorkHome, 'plugins', 'alpha');
  await mkdir(path.join(installRoot, '.dork'), { recursive: true });
  await writeFile(
    path.join(installRoot, '.dork', 'manifest.json'),
    JSON.stringify({
      schemaVersion: 1,
      name: 'alpha',
      version: '1.0.0',
      type: 'plugin',
      description: 'Fixture plugin.',
    })
  );
  if (installedPackageJson !== undefined) {
    await writeFile(path.join(installRoot, 'package.json'), JSON.stringify(installedPackageJson));
  }
  const marketplaceJson: MarketplaceJson = {
    name: 'fixture-marketplace',
    owner: { name: 'Fixture' },
    plugins: [{ name: 'alpha', source: 'https://example.com/alpha' }],
  };
  const sources = [
    {
      name: 'fixture-marketplace',
      source: 'https://example.com/marketplace',
      enabled: true,
      addedAt: '2025-01-01T00:00:00.000Z',
    },
  ];
  const installer = {
    update: vi.fn(),
    resolveLatest: vi.fn(async () => ({ kind: 'resolved' as const, declaredVersion: '2.0.0' })),
    preview: vi.fn(async (_req: InstallRequest) => ({ preview, packagePath: staged })),
  } satisfies InstallerLike;
  const deps: UpdateFlowDeps = {
    dorkHome,
    installer,
    sourceManager: {
      list: vi.fn(async () => sources),
      get: vi.fn(async () => sources[0]!),
    },
    fetcher: {
      fetchMarketplaceJson: vi.fn(async () => marketplaceJson),
      readDorkosSidecar: vi.fn(async () => ({ kind: 'absent' as const })),
      lookupCommitSha: vi.fn(async () => 'a'.repeat(40)),
    },
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
    verifyInstall,
  };
  const plan = await new UpdateFlow(deps).planInstallations({
    installations: await scanInstallationRecords(dorkHome, { agents: [] }),
    disclose: true,
  });
  return plan.checks[0]!;
}

describe('update check: npm libraries (DOR-2393)', () => {
  it('names the libraries the new version downloads and the ones installed now', async () => {
    verifyInstall.mockResolvedValue(CLEAN);
    const check = await setup(
      emptyPreview({
        npmDependencies: [
          { name: 'zod', range: '^4.1.0' },
          { name: 'left-pad', range: '1.3.0' },
        ],
      }),
      { name: 'alpha', dependencies: { zod: '^4.0.0' } }
    );

    expect(check).toMatchObject({
      status: 'update-available',
      npmDependencies: [
        { name: 'zod', range: '^4.1.0' },
        { name: 'left-pad', range: '1.3.0' },
      ],
      installedNpmDependencies: [{ name: 'zod', range: '^4.0.0' }],
    });
  });

  it('reads an installed copy with no package.json as having no libraries', async () => {
    verifyInstall.mockResolvedValue(CLEAN);
    const check = await setup(emptyPreview({ npmDependencies: [{ name: 'zod', range: '^4' }] }));

    expect(check.npmDependencies).toEqual([{ name: 'zod', range: '^4' }]);
    expect(check.installedNpmDependencies).toEqual([]);
  });

  it.each([
    ['the files changed', { status: 'modified', changed: ['package.json'], missing: [] }],
    ['there is no install record', { status: 'unknown', reason: 'no-record' }],
    ['package.json is customized', { status: 'clean', customized: ['package.json'] }],
    [
      'an update kept package.json without proof',
      { status: 'clean', customized: [], unproven: { files: ['package.json'], running: [] } },
    ],
    ['the check was cut short', { status: 'clean', customized: [], truncated: true }],
  ])(
    'never offers the installed list when %s, so no client can trust it',
    async (_why, integrity) => {
      verifyInstall.mockResolvedValue(integrity);
      const check = await setup(emptyPreview({ npmDependencies: [{ name: 'zod', range: '^4' }] }), {
        dependencies: { zod: '^4' },
      });

      expect(check.npmDependencies).toEqual([{ name: 'zod', range: '^4' }]);
      expect(check).not.toHaveProperty('installedNpmDependencies');
    }
  );
});
