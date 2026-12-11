/**
 * {@link PluginInstallFlow} for a plugin that keeps its apps for all agents
 * (DOR-3539): a project install leaves them out and never turns the app off
 * for every agent; the install for all agents keeps them.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Logger } from '@dorkos/shared/logger';
import type { PluginPackageManifest } from '@dorkos/marketplace';
import {
  PluginInstallFlow,
  type ExtensionCompilerLike,
  type ExtensionManagerLike,
} from '../install-plugin.js';

/** Construct a no-op logger that satisfies the {@link Logger} interface. */
function buildLogger(): Logger {
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  };
}

/** Build a minimal valid {@link PluginPackageManifest} with sensible defaults. */
function buildManifest(overrides: Partial<PluginPackageManifest> = {}): PluginPackageManifest {
  return {
    schemaVersion: 1,
    name: 'fixture-plugin',
    version: '0.1.0',
    type: 'plugin',
    description: 'Fixture plugin used by install-plugin tests.',
    tags: [],
    layers: [],
    requires: [],
    extensions: [],
    schedules: [],
    ...overrides,
  };
}

/** Returns true if `target` exists on disk. */
async function pathExists(target: string): Promise<boolean> {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
}

/**
 * Stage a fake plugin package on disk. Returns the absolute path to the
 * package root. The caller is responsible for removing it.
 */
async function stagePackage(opts: {
  manifest: PluginPackageManifest;
  extensions?: { id: string; manifest: Record<string, unknown> }[];
}): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'install-plugin-pkg-'));
  await mkdir(path.join(root, '.dork'), { recursive: true });
  await writeFile(
    path.join(root, '.dork', 'manifest.json'),
    JSON.stringify(opts.manifest, null, 2),
    'utf-8'
  );

  for (const ext of opts.extensions ?? []) {
    const extDir = path.join(root, '.dork', 'extensions', ext.id);
    await mkdir(extDir, { recursive: true });
    await writeFile(
      path.join(extDir, 'extension.json'),
      JSON.stringify(ext.manifest, null, 2),
      'utf-8'
    );
    await writeFile(path.join(extDir, 'index.ts'), 'export const activate = () => {};', 'utf-8');
  }

  return root;
}

/** Build a deps object with mock compiler + manager spies and a tmp dorkHome. */
async function buildDeps() {
  const dorkHome = await mkdtemp(path.join(tmpdir(), 'install-plugin-home-'));
  return {
    dorkHome,
    extensionCompiler: {
      compile: vi
        .fn<ExtensionCompilerLike['compile']>()
        .mockResolvedValue({ code: 'compiled', sourceHash: 'abc123' }),
    },
    extensionManager: {
      enable: vi.fn<ExtensionManagerLike['enable']>().mockResolvedValue(undefined),
      disable: vi.fn<ExtensionManagerLike['disable']>().mockResolvedValue(undefined),
      forgetRunApproval: vi
        .fn<ExtensionManagerLike['forgetRunApproval']>()
        .mockResolvedValue(undefined),
    },
    logger: buildLogger(),
  };
}

describe('PluginInstallFlow', () => {
  const cleanupDirs: string[] = [];

  afterEach(async () => {
    while (cleanupDirs.length > 0) {
      const dir = cleanupDirs.pop();
      if (dir) await rm(dir, { recursive: true, force: true });
    }
    vi.restoreAllMocks();
  });

  describe('a plugin that keeps its apps for all agents (DOR-3539)', () => {
    const appManifest = { id: 'shared-app', name: 'Shared app', version: '0.1.0' };
    /** Install `scoped-plugin` for all agents, carrying its app. */
    const installShared = (dorkHome: string) =>
      mkdir(path.join(dorkHome, 'plugins', 'scoped-plugin', '.dork', 'extensions', 'shared-app'), {
        recursive: true,
      });

    it('keeps the apps in a project install while nothing installed for all agents carries them', async () => {
      const deps = await buildDeps();
      cleanupDirs.push(deps.dorkHome);
      const projectPath = await mkdtemp(path.join(tmpdir(), 'install-plugin-proj-'));
      cleanupDirs.push(projectPath);
      const manifest = buildManifest({
        name: 'scoped-plugin',
        extensions: ['shared-app'],
        extensionScope: 'global',
      });
      const pkgPath = await stagePackage({
        manifest,
        extensions: [{ id: 'shared-app', manifest: appManifest }],
      });
      cleanupDirs.push(pkgPath);

      await new PluginInstallFlow(deps).install(pkgPath, manifest, { projectPath });

      const app = path.join(
        projectPath,
        '.dork',
        'plugins',
        'scoped-plugin',
        '.dork',
        'extensions'
      );
      expect(await pathExists(path.join(app, 'shared-app'))).toBe(true);
      expect(deps.extensionManager.enable).toHaveBeenCalledWith('shared-app');
    });

    it('leaves the apps out of a project install while an install for all agents carries them, and enables nothing', async () => {
      const deps = await buildDeps();
      cleanupDirs.push(deps.dorkHome);
      await installShared(deps.dorkHome);
      const projectPath = await mkdtemp(path.join(tmpdir(), 'install-plugin-proj-'));
      cleanupDirs.push(projectPath);
      const manifest = buildManifest({
        name: 'scoped-plugin',
        extensions: ['shared-app'],
        extensionScope: 'global',
      });
      const pkgPath = await stagePackage({
        manifest,
        extensions: [{ id: 'shared-app', manifest: appManifest }],
      });
      cleanupDirs.push(pkgPath);

      const result = await new PluginInstallFlow(deps).install(pkgPath, manifest, { projectPath });

      const installRoot = path.join(projectPath, '.dork', 'plugins', 'scoped-plugin');
      expect(result.installPath).toBe(installRoot);
      expect(await pathExists(path.join(installRoot, '.dork', 'manifest.json'))).toBe(true);
      expect(await pathExists(path.join(installRoot, '.dork', 'extensions'))).toBe(false);
      expect(deps.extensionCompiler.compile).not.toHaveBeenCalled();
      expect(deps.extensionManager.enable).not.toHaveBeenCalled();
      expect(deps.extensionManager.disable).not.toHaveBeenCalled();
    });

    it('keeps the apps in the install for all agents', async () => {
      const deps = await buildDeps();
      cleanupDirs.push(deps.dorkHome);
      const manifest = buildManifest({
        name: 'scoped-plugin',
        extensions: ['shared-app'],
        extensionScope: 'global',
      });
      const pkgPath = await stagePackage({
        manifest,
        extensions: [{ id: 'shared-app', manifest: appManifest }],
      });
      cleanupDirs.push(pkgPath);

      await new PluginInstallFlow(deps).install(pkgPath, manifest, {});

      const app = path.join(deps.dorkHome, 'plugins', 'scoped-plugin', '.dork', 'extensions');
      expect(await pathExists(path.join(app, 'shared-app'))).toBe(true);
      expect(deps.extensionManager.enable).toHaveBeenCalledWith('shared-app');
    });

    it("never turns the app off for every agent when a project copy that carried it is reinstalled, and forgets that copy's approval", async () => {
      const deps = await buildDeps();
      cleanupDirs.push(deps.dorkHome);
      await installShared(deps.dorkHome);
      const projectPath = await mkdtemp(path.join(tmpdir(), 'install-plugin-proj-'));
      cleanupDirs.push(projectPath);
      const flow = new PluginInstallFlow(deps);

      // The old version carried its app into the project.
      const oldManifest = buildManifest({ name: 'scoped-plugin', extensions: ['shared-app'] });
      const oldPkg = await stagePackage({
        manifest: oldManifest,
        extensions: [{ id: 'shared-app', manifest: appManifest }],
      });
      cleanupDirs.push(oldPkg);
      await flow.install(oldPkg, oldManifest, { projectPath });
      const installRoot = path.join(projectPath, '.dork', 'plugins', 'scoped-plugin');
      expect(await pathExists(path.join(installRoot, '.dork', 'extensions', 'shared-app'))).toBe(
        true
      );
      deps.extensionManager.enable.mockClear();

      // The new version keeps it for all agents.
      const newManifest = buildManifest({
        name: 'scoped-plugin',
        version: '0.2.0',
        extensions: ['shared-app'],
        extensionScope: 'global',
      });
      const newPkg = await stagePackage({
        manifest: newManifest,
        extensions: [{ id: 'shared-app', manifest: appManifest }],
      });
      cleanupDirs.push(newPkg);
      await flow.install(newPkg, newManifest, { projectPath });

      expect(await pathExists(path.join(installRoot, '.dork', 'extensions'))).toBe(false);
      expect(deps.extensionManager.disable).not.toHaveBeenCalled();
      expect(deps.extensionManager.enable).not.toHaveBeenCalled();
      expect(deps.extensionManager.forgetRunApproval).toHaveBeenCalledWith(
        'shared-app',
        installRoot
      );
    });

    it('carries the apps into a project as before when the plugin does not set the field', async () => {
      const deps = await buildDeps();
      cleanupDirs.push(deps.dorkHome);
      const projectPath = await mkdtemp(path.join(tmpdir(), 'install-plugin-proj-'));
      cleanupDirs.push(projectPath);
      const manifest = buildManifest({ name: 'plain-plugin', extensions: ['shared-app'] });
      const pkgPath = await stagePackage({
        manifest,
        extensions: [{ id: 'shared-app', manifest: appManifest }],
      });
      cleanupDirs.push(pkgPath);

      await new PluginInstallFlow(deps).install(pkgPath, manifest, { projectPath });

      const app = path.join(projectPath, '.dork', 'plugins', 'plain-plugin', '.dork', 'extensions');
      expect(await pathExists(path.join(app, 'shared-app'))).toBe(true);
      expect(deps.extensionManager.enable).toHaveBeenCalledWith('shared-app');
    });
  });
});
