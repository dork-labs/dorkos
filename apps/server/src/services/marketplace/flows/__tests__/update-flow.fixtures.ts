/**
 * Shared fixtures for the {@link UpdateFlow} suites: handcrafted installed
 * packages staged under a temp `dorkHome`, and a mocked installer, fetcher
 * and source manager. Split from `update.test.ts` so suites can share them.
 */
import { expect, vi } from 'vitest';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Logger } from '@dorkos/shared/logger';
import { applyAsShown } from '../../__tests__/apply-as-shown.js';
import type { DorkosSidecar, MarketplaceJson, PluginPackageManifest } from '@dorkos/marketplace';
import { UpdateFlow } from '../update.js';
import { pickInstallation } from '../update-selection.js';
import type {
  InstallationUpdateCheck,
  InstallerLike,
  UpdateCheckResult,
  UpdateFlowDeps,
} from '../update-types.js';
import type { InstallMetadata } from '../../installed-metadata.js';
import { scanInstallationRecords } from '../../installed-scanner.js';
import type {
  InstallRequest,
  InstallResult,
  LatestResolution,
  MarketplaceSource,
  PermissionPreview,
  ResolveLatestOptions,
} from '../../types.js';

export const SHA_A = 'a'.repeat(40);

/** Construct a no-op logger that satisfies the {@link Logger} interface. */
export function buildLogger(): Logger {
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  };
}

/** Build a minimal valid {@link PluginPackageManifest}. */
export function buildPluginManifest(
  overrides: Partial<PluginPackageManifest> = {}
): PluginPackageManifest {
  return {
    schemaVersion: 1,
    name: 'fixture-plugin',
    version: '0.1.0',
    type: 'plugin',
    description: 'Fixture plugin used by update tests.',
    tags: [],
    layers: [],
    requires: [],
    extensions: [],
    schedules: [],
    ...overrides,
  };
}

/** What a staged install carries on disk besides its files. */
export interface StageOptions {
  /** `.dork/manifest.json`; `null` for a Claude-Code-only install with none. */
  manifest: PluginPackageManifest | null;
  /** Directory name; defaults to the manifest's name. */
  dirName?: string;
  /** `.claude-plugin/plugin.json`, when the install ships one. */
  pluginJson?: Record<string, unknown>;
  /** Shortcut for `metadata.installedFrom`. */
  installedFrom?: string;
  /** Extra `.dork/install-metadata.json` fields; a sidecar is written when either is set. */
  metadata?: Partial<InstallMetadata>;
}

/** Stage an install under `<dorkHome>/plugins/<name>/`. */
export async function stageInstalledPlugin(
  opts: StageOptions & { dorkHome: string }
): Promise<string> {
  return stagePluginUnder(path.join(opts.dorkHome, 'plugins'), opts);
}

/**
 * Stage a project-scoped plugin under `<projectPath>/.dork/plugins/<name>/` —
 * exactly where `PluginInstallFlow.computeInstallRoot` lands an install that
 * carried a `projectPath`.
 */
export async function stageProjectPlugin(
  opts: StageOptions & { projectPath: string }
): Promise<string> {
  return stagePluginUnder(path.join(opts.projectPath, '.dork', 'plugins'), opts);
}

/**
 * Stage an installed agent package under `<scopeRoot>/agents/<name>/` — the
 * root `AgentInstallFlow` lands an agent in, and a different root from the
 * plugin stagers above, so the two can hold the same package name at once.
 */
export async function stageInstalledAgent(opts: {
  scopeRoot: string;
  name: string;
  version: string;
}): Promise<string> {
  const installRoot = path.join(opts.scopeRoot, 'agents', opts.name);
  await mkdir(path.join(installRoot, '.dork'), { recursive: true });
  await writeFile(
    path.join(installRoot, '.dork', 'manifest.json'),
    JSON.stringify({
      schemaVersion: 1,
      name: opts.name,
      version: opts.version,
      type: 'agent',
      description: 'Fixture agent used by update tests.',
    }),
    'utf-8'
  );
  return installRoot;
}

/** Write an install's files into `<root>/<name>/`. */
export async function stagePluginUnder(root: string, opts: StageOptions): Promise<string> {
  const name = opts.dirName ?? opts.manifest?.name ?? String(opts.pluginJson?.name);
  const installRoot = path.join(root, name);
  await mkdir(path.join(installRoot, '.dork'), { recursive: true });
  if (opts.manifest) {
    await writeFile(
      path.join(installRoot, '.dork', 'manifest.json'),
      JSON.stringify(opts.manifest, null, 2),
      'utf-8'
    );
  }
  if (opts.pluginJson) {
    await mkdir(path.join(installRoot, '.claude-plugin'), { recursive: true });
    await writeFile(
      path.join(installRoot, '.claude-plugin', 'plugin.json'),
      JSON.stringify(opts.pluginJson),
      'utf-8'
    );
  }
  if (opts.installedFrom !== undefined || opts.metadata !== undefined) {
    await writeFile(
      path.join(installRoot, '.dork', 'install-metadata.json'),
      JSON.stringify({
        name,
        version: opts.manifest?.version ?? '0.0.0',
        type: 'plugin',
        installedAt: '2025-01-01T00:00:00.000Z',
        ...(opts.installedFrom !== undefined && { installedFrom: opts.installedFrom }),
        ...opts.metadata,
      }),
      'utf-8'
    );
  }
  return installRoot;
}

/**
 * Build a {@link MarketplaceJson}. Entries set no `version` unless a test
 * asks for one — our real marketplace's shape.
 */
export function buildMarketplaceJson(
  entries: Array<{ name: string; version?: string }>
): MarketplaceJson {
  return {
    name: 'fixture-marketplace',
    owner: { name: 'Fixture' },
    plugins: entries.map((entry) => ({
      name: entry.name,
      source: `https://example.com/${entry.name}`,
      ...(entry.version !== undefined && { version: entry.version }),
    })),
  };
}

/** Build a {@link MarketplaceSource} descriptor. */
export function buildSource(overrides: Partial<MarketplaceSource> = {}): MarketplaceSource {
  return {
    name: 'fixture-marketplace',
    source: 'https://example.com/marketplace',
    enabled: true,
    addedAt: '2025-01-01T00:00:00.000Z',
    ...overrides,
  };
}

/** Build an {@link InstallResult} suitable for returning from a mocked installer. */
export function buildInstallResult(
  name: string,
  version: string,
  installPath: string
): InstallResult {
  return {
    ok: true,
    packageName: name,
    version,
    type: 'plugin',
    installPath,
    manifest: buildPluginManifest({ name, version }),
    warnings: [],
  };
}

/** The fake installer's answer to `resolveLatest`. */
export type ResolveLatestImpl = (
  req: InstallRequest,
  opts: ResolveLatestOptions
) => Promise<LatestResolution>;

/**
 * Build a deps object with mock installer, fetcher, and source manager.
 * `latest` maps a package name to the version its staged tree declares; a
 * test that needs another answer passes `resolveLatest`.
 */
export async function buildDeps(opts: {
  marketplaceJson: MarketplaceJson;
  sidecar?: DorkosSidecar | null;
  sources?: MarketplaceSource[];
  latest?: Record<string, string>;
  resolveLatest?: ResolveLatestImpl;
  now?: () => number;
}): Promise<{
  deps: UpdateFlowDeps;
  dorkHome: string;
  installer: {
    update: ReturnType<typeof vi.fn>;
    resolveLatest: ReturnType<typeof vi.fn<ResolveLatestImpl>>;
    preview: ReturnType<
      typeof vi.fn<
        (req: InstallRequest) => Promise<{ preview: PermissionPreview; packagePath: string }>
      >
    >;
  };
  fetcher: {
    fetchMarketplaceJson: ReturnType<typeof vi.fn>;
    readDorkosSidecar: ReturnType<typeof vi.fn>;
    lookupCommitSha: ReturnType<typeof vi.fn>;
  };
  sourceManager: { list: ReturnType<typeof vi.fn>; get: ReturnType<typeof vi.fn> };
}> {
  const dorkHome = await mkdtemp(path.join(tmpdir(), 'update-flow-home-'));
  const resolveLatest = vi.fn<ResolveLatestImpl>(
    opts.resolveLatest ??
      (async (req) => ({ kind: 'resolved', declaredVersion: opts.latest?.[req.name] }))
  );
  const installer = {
    update: vi.fn(async (req: InstallRequest) =>
      buildInstallResult(req.name, '2.0.0', path.join(dorkHome, 'plugins', req.name))
    ),
    resolveLatest,
    // Staged into a real (empty) directory: a check hashes the staged files.
    preview: vi.fn(async (_req: InstallRequest) => ({
      preview: buildEmptyPreview(),
      packagePath: dorkHome,
    })),
  } satisfies InstallerLike;
  const sources = opts.sources ?? [buildSource()];
  const fetcher = {
    fetchMarketplaceJson: vi.fn(async () => opts.marketplaceJson),
    readDorkosSidecar: vi.fn(async () =>
      opts.sidecar ? { kind: 'found' as const, sidecar: opts.sidecar } : { kind: 'absent' as const }
    ),
    lookupCommitSha: vi.fn(async () => SHA_A),
  };
  const sourceManager = {
    list: vi.fn(async () => sources),
    get: vi.fn(async (name: string) => sources.find((s) => s.name === name) ?? null),
  };

  const deps: UpdateFlowDeps = {
    dorkHome,
    installer,
    sourceManager,
    fetcher,
    logger: buildLogger(),
    ...(opts.now && { now: opts.now }),
  };

  return { deps, dorkHome, installer, fetcher, sourceManager };
}

/** A preview that declares nothing, which a test overrides one field of. */
export function buildEmptyPreview(overrides: Partial<PermissionPreview> = {}): PermissionPreview {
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

/** A fake `resolveLatest` that consults the memoized commit lookup, as the real one does. */
export function lookingUp(ref = 'main', answer: LatestResolution = { kind: 'unchanged' }) {
  return async (_req: InstallRequest, opts: ResolveLatestOptions): Promise<LatestResolution> => {
    try {
      await opts.commitLookup('https://example.com/marketplace', ref);
    } catch (err) {
      return { kind: 'unresolved', reason: (err as Error).message };
    }
    return answer;
  };
}

/**
 * Check one package by name the way the per-package route does: scan the
 * request's scope and check the installation the name means. With `apply`,
 * that one installation is applied the only way the flow allows
 * ({@link applyAsShown}), as a named `marketplace_update` would.
 */
export async function runNamed(
  flow: UpdateFlow,
  dorkHome: string,
  req: { name: string; apply?: boolean; projectPath?: string }
): Promise<{ checks: UpdateCheckResult[]; applied: InstallResult[] }> {
  const inScope = await scanInstallationRecords(
    dorkHome,
    req.projectPath ? { projectPath: req.projectPath } : { agents: [] }
  );
  const installation = pickInstallation(inScope, req.name);
  if (req.apply && installation) return applyAsShown(flow, [installation]);
  const { checks } = await flow.run({ name: req.name, installation });
  return { checks, applied: [] };
}

/**
 * Check every installation in view through the all-packages door, the way the
 * route does: one scan, handed to `planInstallations`. With `apply`, every
 * stale one is applied held to what its check disclosed ({@link applyAsShown}).
 */
export async function checkAll(
  flow: UpdateFlow,
  dorkHome: string,
  opts: { apply?: boolean; projectPath?: string } = {}
): Promise<{ checks: InstallationUpdateCheck[]; applied: InstallResult[] }> {
  const installations = await scanInstallationRecords(
    dorkHome,
    opts.projectPath ? { projectPath: opts.projectPath } : { agents: [] }
  );
  if (opts.apply) return applyAsShown(flow, installations);
  const { checks } = await flow.planInstallations({ installations });
  return { checks, applied: [] };
}

/** Every result keeps `hasUpdate` a pure function of `status`. */
export function expectConsistent(checks: UpdateCheckResult[]): void {
  for (const check of checks) {
    expect(check.hasUpdate).toBe(check.status === 'update-available');
  }
}
