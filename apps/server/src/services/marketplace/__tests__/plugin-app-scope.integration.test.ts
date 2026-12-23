/**
 * Updating a project install of a plugin whose new version keeps its apps for
 * all agents (DOR-3539), with the REAL {@link ExtensionManager}, installer and
 * config, in a temp `dorkHome`, so what is asserted is what a person
 * gets: the stored approvals, the enabled list and whether the app runs.
 *
 * The old version carried its app into the project; the new one leaves it out
 * while an install for all agents carries it. The update must then remove the
 * project's copy, never turn the app off by id (which would stop it for every
 * agent), and never touch the approval of the copy installed for all agents.
 * With nothing installed for all agents, the project keeps its app.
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
import { PersonCardYes } from '../flows/approval-carry.js';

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

  /** An update a person approved by its files, on its card. */
  async function approvedUpdate(dir: string) {
    await harness().update({
      name: dir,
      approvedContentHash: await packageContentHash(dir),
      projectPath: project,
      installRoot: path.join(project, '.dork', 'plugins', PLUGIN),
      cardYes: new PersonCardYes({ accountId: 'install:sample', kind: 'person', name: 'Sam' }),
    });
    await manager.whenIdle();
  }

  it('keeps the app in the project, still running, while nothing is installed for all agents', async () => {
    const first = await harness().install({
      name: await writeVersion('1.0.0', false),
      projectPath: project,
    });
    expect(await manager.approveToRun('shared-app')).not.toBeNull();

    await approvedUpdate(await writeVersion('2.0.0', true));

    // Leaving it out would leave the person with no app at all.
    expect(await exists(path.join(first.installPath, '.dork', 'extensions', 'shared-app'))).toBe(
      true
    );
    expect(extensions().enabled).toContain('shared-app');
    expect(runs()).toBe(true);
  });

  it('never touches the approval of the copy installed for all agents, which keeps running', async () => {
    const shared = await harness().install({ name: await writeVersion('1.0.0', false) });
    expect(await manager.approveToRun('shared-app')).not.toBeNull();
    const sharedApproval = extensions().approvedSources?.['shared-app'];
    expect(sharedApproval?.path).toContain(shared.installPath);
    await harness().install({ name: await writeVersion('1.0.0', false), projectPath: project });
    await manager.whenIdle();

    await approvedUpdate(await writeVersion('2.0.0', true));

    // The project copy's app is gone, and nothing was turned off by id.
    const projectCopy = path.join(project, '.dork', 'plugins', PLUGIN, '.dork', 'extensions');
    expect(await exists(projectCopy)).toBe(false);
    expect(extensions().disabled).not.toContain('shared-app');
    expect(extensions().approvedSources?.['shared-app']).toEqual(sharedApproval);
    expect(manager.get('shared-app')?.path).toContain(shared.installPath);
    expect(runs()).toBe(true);
  });
});
