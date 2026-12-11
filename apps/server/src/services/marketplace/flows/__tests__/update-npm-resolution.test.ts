/**
 * DOR-2393: an update check says when the new version changes which exact
 * library versions npm fetches, through a shipped lockfile, shrinkwrap,
 * `overrides` or `node_modules`, even when every declared name and range
 * stays the same. Shown, never bound: the content hash already binds them.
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

// The installed copy's integrity decides whether its files are trusted; the
// flow is handed this fake through its deps.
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

/** Write each `relPath: text` under `root`. */
async function putAll(root: string, files: Record<string, string>): Promise<void> {
  for (const [rel, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, rel)), { recursive: true });
    await writeFile(path.join(root, rel), text);
  }
}

const ZOD = [{ name: 'zod', range: '^4.0.0' }];
const PACKAGE_JSON = JSON.stringify({ name: 'alpha', dependencies: { zod: '^4.0.0' } });

/** A lockfile pinning zod to one tarball. */
function lockfile(resolved: string): string {
  return JSON.stringify({
    name: 'alpha',
    lockfileVersion: 3,
    packages: {
      '': { dependencies: { zod: '^4.0.0' } },
      'node_modules/zod': { version: '4.0.0', resolved, integrity: `sha512-${resolved.length}` },
    },
  });
}
const REGISTRY_LOCK = lockfile('https://registry.npmjs.org/zod/-/zod-4.0.0.tgz');
const OTHER_LOCK = lockfile('https://registry.example.test/zod/-/zod-4.0.0.tgz');

function preview(): PermissionPreview {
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
    npmDependencies: ZOD,
    externalHosts: [],
    requires: [],
    conflicts: [],
  };
}

/**
 * One global plugin `alpha` at 1.0.0 holding `installed`, offered 2.0.0 whose
 * staged package holds `next`. Both declare zod `^4.0.0`.
 */
async function checkOf(installed: Record<string, string>, next: Record<string, string>) {
  const dorkHome = await tempDir('update-res-home-');
  const staged = await tempDir('update-res-staged-');
  const installRoot = path.join(dorkHome, 'plugins', 'alpha');
  await putAll(installRoot, {
    '.dork/manifest.json': JSON.stringify({
      schemaVersion: 1,
      name: 'alpha',
      version: '1.0.0',
      type: 'plugin',
      description: 'Fixture plugin.',
    }),
    'package.json': PACKAGE_JSON,
    ...installed,
  });
  await putAll(staged, { 'package.json': PACKAGE_JSON, ...next });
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
    preview: vi.fn(async (_req: InstallRequest) => ({ preview: preview(), packagePath: staged })),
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
  const check = plan.checks[0]!;
  expect(check.status).toBe('update-available');
  expect(check.npmDependencies).toEqual(ZOD);
  return check;
}

describe('update check: which library versions npm fetches (DOR-2393)', () => {
  it('is false when the new version ships none of the files that steer npm', async () => {
    verifyInstall.mockResolvedValue(CLEAN);
    const check = await checkOf({}, {});
    expect(check.npmResolutionChanged).toBe(false);
  });

  it('is true for a new lockfile that points the same range somewhere else', async () => {
    verifyInstall.mockResolvedValue(CLEAN);
    const check = await checkOf(
      { 'package-lock.json': REGISTRY_LOCK },
      { 'package-lock.json': OTHER_LOCK }
    );
    expect(check.npmResolutionChanged).toBe(true);
  });

  it('is true for a lockfile the installed copy did not have', async () => {
    verifyInstall.mockResolvedValue(CLEAN);
    const check = await checkOf({}, { 'package-lock.json': OTHER_LOCK });
    expect(check.npmResolutionChanged).toBe(true);
  });

  it('is false for the same lockfile on both sides', async () => {
    verifyInstall.mockResolvedValue(CLEAN);
    const check = await checkOf(
      { 'package-lock.json': REGISTRY_LOCK },
      { 'package-lock.json': REGISTRY_LOCK }
    );
    expect(check.npmResolutionChanged).toBe(false);
  });

  it('is true for a new shrinkwrap', async () => {
    verifyInstall.mockResolvedValue(CLEAN);
    const check = await checkOf({}, { 'npm-shrinkwrap.json': OTHER_LOCK });
    expect(check.npmResolutionChanged).toBe(true);
  });

  it('is true for a new overrides entry, and false for the same one in another key order', async () => {
    verifyInstall.mockResolvedValue(CLEAN);
    const withOverrides = (overrides: unknown) =>
      JSON.stringify({ name: 'alpha', dependencies: { zod: '^4.0.0' }, overrides });
    const added = await checkOf(
      {},
      { 'package.json': withOverrides({ zod: 'https://registry.example.test/zod.tgz' }) }
    );
    expect(added.npmResolutionChanged).toBe(true);

    const same = await checkOf(
      { 'package.json': withOverrides({ a: '1.0.0', b: { c: '2.0.0' } }) },
      { 'package.json': withOverrides({ b: { c: '2.0.0' }, a: '1.0.0' }) }
    );
    expect(same.npmResolutionChanged).toBe(false);
  });

  it('is true for a shipped node_modules', async () => {
    verifyInstall.mockResolvedValue(CLEAN);
    const check = await checkOf(
      { 'node_modules/zod/index.js': 'export const z = 1;' },
      { 'node_modules/zod/index.js': 'export const z = 2;' }
    );
    expect(check.npmResolutionChanged).toBe(true);
  });

  it.each([
    ['the files changed', { status: 'modified', changed: ['package-lock.json'], missing: [] }],
    ['there is no install record', { status: 'unknown', reason: 'no-record' }],
    ['the lockfile is customized', { status: 'clean', customized: ['package-lock.json'] }],
    ['the check was cut short', { status: 'clean', customized: [], truncated: true }],
  ])(
    'is true for the same lockfile when %s, so the installed one is not trusted',
    async (_why, integrity) => {
      verifyInstall.mockResolvedValue(integrity);
      const check = await checkOf(
        { 'package-lock.json': REGISTRY_LOCK },
        { 'package-lock.json': REGISTRY_LOCK }
      );
      expect(check.npmResolutionChanged).toBe(true);
    }
  );

  it('is true for the same overrides when the installed package.json is not vouched for', async () => {
    verifyInstall.mockResolvedValue({ status: 'clean', customized: ['package.json'] });
    const pkg = JSON.stringify({
      name: 'alpha',
      dependencies: { zod: '^4.0.0' },
      overrides: { a: '1' },
    });
    const check = await checkOf({ 'package.json': pkg }, { 'package.json': pkg });
    expect(check.npmResolutionChanged).toBe(true);
  });
});
