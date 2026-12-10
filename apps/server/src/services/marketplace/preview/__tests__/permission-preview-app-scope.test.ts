/**
 * The permission preview for a plugin that keeps its apps for all agents
 * (DOR-3539): a project install lists none of them and says where they come
 * from; the install for all agents lists them as usual.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PluginPackageManifest } from '@dorkos/marketplace';
import { writeInstallMetadata } from '../../installed-metadata.js';
import { PermissionPreviewBuilder, type ConflictDetectorLike } from '../permission-preview.js';

/** A plugin manifest with test defaults. */
function pluginManifest(
  name: string,
  overrides: Partial<PluginPackageManifest> = {}
): PluginPackageManifest {
  return {
    schemaVersion: 1,
    name,
    version: '1.0.0',
    type: 'plugin',
    description: `${name} test fixture`,
    tags: [],
    layers: [],
    requires: [],
    extensions: [],
    schedules: [],
    ...overrides,
  };
}

/** Write a package with a manifest and the given apps. */
async function createFixturePackage(
  root: string,
  manifest: PluginPackageManifest,
  options: { extensions?: { id: string; externalHosts?: string[] }[] } = {}
): Promise<string> {
  const pkgPath = join(root, manifest.name);
  await mkdir(join(pkgPath, '.dork'), { recursive: true });
  await writeFile(join(pkgPath, '.dork', 'manifest.json'), JSON.stringify(manifest, null, 2));
  for (const ext of options.extensions ?? []) {
    const extDir = join(pkgPath, '.dork', 'extensions', ext.id);
    await mkdir(extDir, { recursive: true });
    const extManifest: Record<string, unknown> = { id: ext.id, name: ext.id, version: '1.0.0' };
    if (ext.externalHosts) extManifest.serverCapabilities = { externalHosts: ext.externalHosts };
    await writeFile(join(extDir, 'extension.json'), JSON.stringify(extManifest, null, 2));
  }
  return pkgPath;
}

describe('PermissionPreviewBuilder', () => {
  let dorkHome: string;
  let pkgRoot: string;
  let detector: ConflictDetectorLike;
  let builder: PermissionPreviewBuilder;

  beforeEach(async () => {
    dorkHome = await mkdtemp(join(tmpdir(), 'permission-preview-home-'));
    pkgRoot = await mkdtemp(join(tmpdir(), 'permission-preview-pkg-'));
    detector = { detect: vi.fn().mockResolvedValue([]) };
    builder = new PermissionPreviewBuilder(dorkHome, detector);
  });

  afterEach(async () => {
    await rm(dorkHome, { recursive: true, force: true });
    await rm(pkgRoot, { recursive: true, force: true });
  });

  describe('a plugin that keeps its apps for all agents (DOR-3539)', () => {
    const scoped = (version: string) =>
      pluginManifest('scoped-suite', {
        version,
        displayName: 'Scoped Suite',
        extensions: ['scoped-app'],
        extensionScope: 'global',
      });

    /** Install `scoped-suite` for all agents at `version`, carrying its app. */
    async function installShared(version: string) {
      const root = join(dorkHome, 'plugins', 'scoped-suite');
      await mkdir(join(root, '.dork', 'extensions', 'scoped-app'), { recursive: true });
      await writeInstallMetadata(root, {
        name: 'scoped-suite',
        version,
        type: 'plugin',
        installedAt: '2026-01-01T00:00:00.000Z',
      });
    }

    it('lists none of its apps for a project install while an install for all agents carries them', async () => {
      await installShared('2.0.0');
      const projectPath = await mkdtemp(join(tmpdir(), 'permission-preview-project-'));
      try {
        const manifest = scoped('2.0.0');
        const pkgPath = await createFixturePackage(pkgRoot, manifest, {
          extensions: [{ id: 'scoped-app', externalHosts: ['api.example.test'] }],
        });

        const preview = await builder.build(pkgPath, manifest, { projectPath });

        expect(preview.extensions).toEqual([]);
        expect(preview.externalHosts).toEqual([]);
        expect(preview.fileChanges.some((f) => f.path.includes('extensions'))).toBe(false);
        expect(preview.fileChanges.length).toBeGreaterThan(0);
        // Same version: nothing to say.
        expect(preview.appsLeftOut).toEqual({
          version: '2.0.0',
          sharedVersion: '2.0.0',
          description: '',
        });
        expect(detector.detect).toHaveBeenCalledWith(expect.objectContaining({ omitApps: true }));
      } finally {
        await rm(projectPath, { recursive: true, force: true });
      }
    });

    it('keeps and lists its apps for a project install when nothing is installed for all agents', async () => {
      const projectPath = await mkdtemp(join(tmpdir(), 'permission-preview-project-'));
      try {
        const manifest = scoped('2.0.0');
        const pkgPath = await createFixturePackage(pkgRoot, manifest, {
          extensions: [{ id: 'scoped-app' }],
        });

        const preview = await builder.build(pkgPath, manifest, { projectPath });

        expect(preview.extensions.map((e) => e.id)).toEqual(['scoped-app']);
        expect(preview.appsLeftOut).toBeUndefined();
      } finally {
        await rm(projectPath, { recursive: true, force: true });
      }
    });

    it('compares with the version installed for all agents', async () => {
      await installShared('1.0.0');
      const projectPath = await mkdtemp(join(tmpdir(), 'permission-preview-project-'));
      try {
        const manifest = scoped('2.0.0');
        const pkgPath = await createFixturePackage(pkgRoot, manifest, {
          extensions: [{ id: 'scoped-app' }],
        });

        const preview = await builder.build(pkgPath, manifest, { projectPath });

        expect(preview.appsLeftOut?.sharedVersion).toBe('1.0.0');
        expect(preview.appsLeftOut?.description).toBe(
          "Scoped Suite's app for all agents is on v1.0.0. This agent gets v2.0.0. Update Scoped Suite for all agents so both are on v2.0.0."
        );
      } finally {
        await rm(projectPath, { recursive: true, force: true });
      }
    });

    it('lists its apps as usual for the install for all agents', async () => {
      const manifest = scoped('2.0.0');
      const pkgPath = await createFixturePackage(pkgRoot, manifest, {
        extensions: [{ id: 'scoped-app' }],
      });

      const preview = await builder.build(pkgPath, manifest);

      expect(preview.extensions.map((e) => e.id)).toEqual(['scoped-app']);
      expect(preview.appsLeftOut).toBeUndefined();
    });
  });
});
