/**
 * Updating a project install of a plugin whose new version keeps its apps for
 * all agents (DOR-3539), with the REAL {@link ExtensionManager}, installer and
 * config, in a temp `dorkHome`, so what is asserted is what a person
 * gets: the stored approvals, the enabled list and whether the app runs.
 *
 * The old version carried its app into the project; the new one leaves it out.
 * The update must remove that copy and its approval, never turn the app off by
 * id (which would stop it for every agent), and never touch the approval of
 * the copy installed for all agents.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { initBoundary } from '../../../lib/boundary.js';
import { buildInstallerForTests } from './installer-harness.js';

import { configManager, initConfigManager } from '../../core/config-manager.js';
import { ExtensionManager } from '../../extensions/extension-manager.js';
import { mayRunExtensionCode } from '../../extensions/extension-load-policy.js';
import { createUpdateApprovals } from '../../extensions/pin/update-carry.js';
import { packageContentHash } from '../lib/content-hash.js';

const PLUGIN = 'scoped-plugin';

/** The stored `extensions` config, as the manager left it. */
function extensions() {
  return configManager.get('extensions');
}

/** Whether `target` exists on disk. */
async function exists(target: string): Promise<boolean> {
  return stat(target).then(
    () => true,
    () => false
  );
}

describe('updating a project install to a version that keeps its app for all agents', () => {
  let root: string;
  let dorkHome: string;
  let sources: string;
  let project: string;
  let manager: ExtensionManager;

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'dorkos-plugin-app-scope-'));
    dorkHome = path.join(root, 'dork');
    sources = path.join(root, 'sources');
    project = path.join(root, 'project');
    await mkdir(path.join(dorkHome, 'plugins'), { recursive: true });
    await mkdir(sources, { recursive: true });
    await mkdir(project, { recursive: true });
    await initBoundary(sources);
    initConfigManager(dorkHome);
    manager = new ExtensionManager(dorkHome);
    await manager.updateCwd(project);
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true }).catch(() => undefined);
  });

  /** Write one version of the plugin, carrying the app `shared-app`. */
  async function writeVersion(version: string, scoped: boolean): Promise<string> {
    const dir = path.join(sources, version, PLUGIN);
    await mkdir(path.join(dir, '.claude-plugin'), { recursive: true });
    await writeFile(
      path.join(dir, '.claude-plugin', 'plugin.json'),
      JSON.stringify({ name: PLUGIN, version, description: 'Scoped plugin fixture' })
    );
    await mkdir(path.join(dir, '.dork', 'extensions', 'shared-app'), { recursive: true });
    await writeFile(
      path.join(dir, '.dork', 'manifest.json'),
      JSON.stringify({
        schemaVersion: 1,
        name: PLUGIN,
        version,
        type: 'plugin',
        description: 'A plugin that carries an app',
        author: 'DorkOS',
        license: 'MIT',
        layers: ['extensions'],
        extensions: ['shared-app'],
        ...(scoped && { extensionScope: 'global' }),
      })
    );
    await writeFile(
      path.join(dir, '.dork', 'extensions', 'shared-app', 'extension.json'),
      JSON.stringify({ id: 'shared-app', name: 'shared-app', version, entry: './index.ts' })
    );
    await writeFile(
      path.join(dir, '.dork', 'extensions', 'shared-app', 'index.ts'),
      'export {};\n'
    );
    return dir;
  }

  function harness() {
    return buildInstallerForTests(dorkHome, {
      extensionManager: manager,
      updateApprovals: createUpdateApprovals(manager, () => extensions()),
    }).installer;
  }

  /** Whether the load gate lets the app's code run right now. */
  function runs(): boolean {
    const record = manager.get('shared-app');
    return record !== undefined && mayRunExtensionCode(record, extensions());
  }

  /** An update a person approved by its files. */
  async function approvedUpdate(dir: string) {
    await harness().update({
      name: dir,
      approvedContentHash: await packageContentHash(dir),
      projectPath: project,
    });
    await manager.whenIdle();
  }

  it('removes the project copy and its approval, and leaves the app on', async () => {
    const first = await harness().install({
      name: await writeVersion('1.0.0', false),
      projectPath: project,
    });
    expect(await manager.approveToRun('shared-app')).not.toBeNull();
    expect(extensions().approvedSources?.['shared-app']?.path).toContain(first.installPath);

    await approvedUpdate(await writeVersion('2.0.0', true));

    expect(await exists(path.join(first.installPath, '.dork', 'manifest.json'))).toBe(true);
    expect(await exists(path.join(first.installPath, '.dork', 'extensions'))).toBe(false);
    expect(extensions().approvedSources?.['shared-app']).toBeUndefined();
    // Never turned off by id: that would stop every other copy too.
    expect(extensions().disabled).not.toContain('shared-app');
    expect(extensions().enabled).toContain('shared-app');
  });

  it('never touches the approval of the copy installed for all agents, which keeps running', async () => {
    const shared = await harness().install({ name: await writeVersion('1.0.0', false) });
    expect(await manager.approveToRun('shared-app')).not.toBeNull();
    const sharedApproval = extensions().approvedSources?.['shared-app'];
    expect(sharedApproval?.path).toContain(shared.installPath);
    await harness().install({ name: await writeVersion('1.0.0', false), projectPath: project });
    await manager.whenIdle();

    await approvedUpdate(await writeVersion('2.0.0', true));

    expect(extensions().approvedSources?.['shared-app']).toEqual(sharedApproval);
    expect(manager.get('shared-app')?.path).toContain(shared.installPath);
    expect(runs()).toBe(true);
  });
});
