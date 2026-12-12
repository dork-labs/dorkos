/**
 * DOR-2393: an update check says when the new version changes which exact
 * library versions npm fetches, through a shipped lockfile, shrinkwrap,
 * `overrides` or `node_modules`, even when every declared name and range
 * stays the same. It compares the new version's staged files with the
 * fingerprint the install recorded from its own staged files, never with the
 * installed folder, which npm rewrites. Shown, never bound: the content hash
 * already binds them.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { MarketplaceJson } from '@dorkos/marketplace';
import { UpdateFlow } from '../update.js';
import type { InstallerLike, UpdateFlowDeps } from '../update-types.js';
import { scanInstallationRecords } from '../../installed-scanner.js';
import { INSTALL_METADATA_PATH, writeInstallMetadata } from '../../installed-metadata.js';
import { recordableContentHash } from '../../installer/metadata.js';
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

/** How the installed copy's record reads. */
interface Installed {
  /** The files its own staged package shipped, beside `package.json`. */
  shipped?: Record<string, string>;
  /** Leave the recorded fingerprint out, as an older install did. */
  unrecorded?: true;
  /** Write install metadata nobody can read. */
  garbled?: true;
}

/**
 * One global plugin `alpha` at 1.0.0, recorded from `installed.shipped` by the
 * real install writer, offered 2.0.0 whose staged package holds `next`. Both
 * declare zod `^4.0.0`. `prepareNext` may change the staged tree further.
 */
async function checkOf(
  installed: Installed,
  next: Record<string, string>,
  prepareNext?: (staged: string) => Promise<void>
) {
  const dorkHome = await tempDir('update-res-home-');
  const staged = await tempDir('update-res-staged-');
  const shipped = await tempDir('update-res-shipped-');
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
    // What npm writes into the installed copy is never read.
    'package-lock.json': 'rewritten by npm',
    'node_modules/zod/index.js': 'installed by npm',
  });
  // The installed version as it arrived, recorded the way an install records it.
  await putAll(shipped, { 'package.json': PACKAGE_JSON, ...installed.shipped });
  const shippedHash = await recordableContentHash(shipped);
  if (installed.garbled) {
    await putAll(installRoot, { [INSTALL_METADATA_PATH]: '{not json' });
  } else {
    await writeInstallMetadata(installRoot, {
      name: 'alpha',
      version: '1.0.0',
      type: 'plugin',
      installedFrom: 'fixture-marketplace',
      installedAt: '2025-01-01T00:00:00.000Z',
      ...shippedHash,
      ...(installed.unrecorded && { npmResolutionFingerprint: undefined }),
    });
  }
  await putAll(staged, { 'package.json': PACKAGE_JSON, ...next });
  await prepareNext?.(staged);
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

const withOverrides = (overrides: unknown) =>
  JSON.stringify({ name: 'alpha', dependencies: { zod: '^4.0.0' }, overrides });

describe('update check: which library versions npm fetches (DOR-2393)', () => {
  it('is false when the new version ships none of the files that steer npm', async () => {
    verifyInstall.mockResolvedValue(CLEAN);
    expect((await checkOf({}, {})).npmResolutionChanged).toBe(false);
    // Even with no record at all: there is nothing to compare.
    expect((await checkOf({ unrecorded: true }, {})).npmResolutionChanged).toBe(false);
  });

  it('is false for the same lockfile, whatever npm wrote into the installed copy', async () => {
    verifyInstall.mockResolvedValue(CLEAN);
    const check = await checkOf(
      { shipped: { 'package-lock.json': REGISTRY_LOCK } },
      { 'package-lock.json': REGISTRY_LOCK }
    );
    expect(check.npmResolutionChanged).toBe(false);
  });

  it('is false for the same overrides and no lockfile', async () => {
    verifyInstall.mockResolvedValue(CLEAN);
    const check = await checkOf(
      { shipped: { 'package.json': withOverrides({ a: '1.0.0', b: { c: '2.0.0' } }) } },
      { 'package.json': withOverrides({ b: { c: '2.0.0' }, a: '1.0.0' }) }
    );
    expect(check.npmResolutionChanged).toBe(false);
  });

  it('is false for the same shipped node_modules', async () => {
    verifyInstall.mockResolvedValue(CLEAN);
    const modules = { 'node_modules/zod/index.js': 'export const z = 1;' };
    expect((await checkOf({ shipped: modules }, modules)).npmResolutionChanged).toBe(false);
  });

  it.each([
    [
      'a lockfile that points the same range somewhere else',
      { 'package-lock.json': REGISTRY_LOCK },
      { 'package-lock.json': OTHER_LOCK },
    ],
    ['a lockfile the installed version did not ship', {}, { 'package-lock.json': OTHER_LOCK }],
    ['a new shrinkwrap', {}, { 'npm-shrinkwrap.json': OTHER_LOCK }],
    [
      'a new overrides entry',
      {},
      { 'package.json': withOverrides({ zod: 'https://registry.example.test/zod.tgz' }) },
    ],
    [
      'a changed shipped node_modules',
      { 'node_modules/zod/index.js': 'export const z = 1;' },
      { 'node_modules/zod/index.js': 'export const z = 2;' },
    ],
    ['a newly shipped node_modules', {}, { 'node_modules/zod/index.js': 'export const z = 2;' }],
  ])('is true for %s', async (_what, shipped, next) => {
    verifyInstall.mockResolvedValue(CLEAN);
    expect((await checkOf({ shipped }, next)).npmResolutionChanged).toBe(true);
  });

  it('is true for a lockfile when the install recorded no fingerprint', async () => {
    verifyInstall.mockResolvedValue(CLEAN);
    const check = await checkOf(
      { shipped: { 'package-lock.json': REGISTRY_LOCK }, unrecorded: true },
      { 'package-lock.json': REGISTRY_LOCK }
    );
    expect(check.npmResolutionChanged).toBe(true);
  });

  it('is true for a lockfile when the install metadata cannot be read', async () => {
    verifyInstall.mockResolvedValue(CLEAN);
    const check = await checkOf(
      { shipped: { 'package-lock.json': REGISTRY_LOCK }, garbled: true },
      { 'package-lock.json': REGISTRY_LOCK }
    );
    expect(check.npmResolutionChanged).toBe(true);
  });

  it.each([
    ['the integrity check fails', () => verifyInstall.mockRejectedValue(new Error('boom'))],
    [
      'the files changed',
      () =>
        verifyInstall.mockResolvedValue({
          status: 'modified',
          changed: ['x'],
          missing: [],
          added: [],
          customized: [],
        }),
    ],
    [
      'there is no install record',
      () => verifyInstall.mockResolvedValue({ status: 'unknown', reason: 'no-record' }),
    ],
    [
      'the check was cut short',
      () => verifyInstall.mockResolvedValue({ ...CLEAN, truncated: true }),
    ],
  ])('is true for the same lockfile when %s', async (_why, arrange) => {
    arrange();
    const check = await checkOf(
      { shipped: { 'package-lock.json': REGISTRY_LOCK } },
      { 'package-lock.json': REGISTRY_LOCK }
    );
    expect(check.npmResolutionChanged).toBe(true);
  });

  it('is true for a lockfile the new version ships as a link', async () => {
    verifyInstall.mockResolvedValue(CLEAN);
    const elsewhere = await tempDir('update-res-elsewhere-');
    await writeFile(path.join(elsewhere, 'lock.json'), REGISTRY_LOCK);
    const check = await checkOf({ shipped: { 'package-lock.json': REGISTRY_LOCK } }, {}, (staged) =>
      symlink(path.join(elsewhere, 'lock.json'), path.join(staged, 'package-lock.json'))
    );
    expect(check.npmResolutionChanged).toBe(true);
  });
});
