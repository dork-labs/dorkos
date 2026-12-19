/**
 * @vitest-environment node
 *
 * Two of `workspace_snapshot`'s counts (DOR-5695): which schedules count, and
 * that installs inside an agent's own folder count beside the all-agents ones,
 * while nothing linked in from outside that folder does.
 */
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { countLiveSchedules, countPackages } from '../workspace-snapshot-sources.js';

describe('countLiveSchedules', () => {
  it('counts only schedules that would run', () => {
    expect(
      countLiveSchedules([
        { enabled: true, status: 'active' },
        { enabled: true, status: 'active', declined: false },
        { enabled: false, status: 'active' },
        { enabled: true, status: 'paused' },
        { enabled: true, status: 'pending_approval' },
        { enabled: true, status: 'active', declined: true },
      ])
    ).toBe(2);
  });
});

describe('countPackages', () => {
  let dorkHome: string;
  let agentFolder: string;

  beforeEach(async () => {
    dorkHome = await mkdtemp(join(tmpdir(), 'snapshot-packages-home-'));
    agentFolder = await mkdtemp(join(tmpdir(), 'snapshot-packages-agent-'));
  });

  afterEach(async () => {
    await rm(dorkHome, { recursive: true, force: true });
    await rm(agentFolder, { recursive: true, force: true });
  });

  /** Lay down an installed plugin the way the install pipeline leaves one. */
  async function installPlugin(root: string, name: string): Promise<void> {
    const dir = join(root, 'plugins', name, '.dork');
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, 'manifest.json'),
      JSON.stringify({ schemaVersion: 1, type: 'plugin', name, version: '1.0.0' })
    );
  }

  it('counts installs for all agents and inside one agent folder', async () => {
    await installPlugin(dorkHome, 'shared-tool');
    await installPlugin(join(agentFolder, '.dork'), 'own-tool');

    expect(await countPackages(dorkHome, [{ projectPath: agentFolder }])).toBe(2);
  });

  describe('with a folder outside the agent', () => {
    let outside: string;

    beforeEach(async () => {
      outside = await mkdtemp(join(tmpdir(), 'snapshot-packages-outside-'));
    });

    afterEach(async () => {
      await rm(outside, { recursive: true, force: true });
    });

    it('skips an agent whose .dork folder links out of it', async () => {
      await installPlugin(outside, 'elsewhere-tool');
      await symlink(outside, join(agentFolder, '.dork'));

      expect(await countPackages(dorkHome, [{ projectPath: agentFolder }])).toBe(0);
    });

    it('does not count a package linked in from outside the agent folder', async () => {
      await installPlugin(outside, 'elsewhere-tool');
      await installPlugin(join(agentFolder, '.dork'), 'own-tool');
      await symlink(
        join(outside, 'plugins', 'elsewhere-tool'),
        join(agentFolder, '.dork', 'plugins', 'elsewhere-tool')
      );

      expect(await countPackages(dorkHome, [{ projectPath: agentFolder }])).toBe(1);
    });

    it('does not count a dev link to a working copy outside the agent folder', async () => {
      await installPlugin(join(agentFolder, '.dork'), 'own-tool');
      // The scanner lists a recorded dev link even when its folder is gone.
      const project = await realpath(agentFolder);
      await mkdir(join(dorkHome, 'marketplace'), { recursive: true });
      await writeFile(
        join(dorkHome, 'marketplace', 'dev-links.json'),
        JSON.stringify({
          version: 1,
          links: [
            {
              name: 'working-copy',
              type: 'plugin',
              scope: 'project',
              projectPath: project,
              slot: join(project, '.dork', 'plugins', 'working-copy'),
              target: join(outside, 'working-copy'),
              linkedAt: '2026-12-01T00:00:00.000Z',
              linkedVia: 'terminal',
            },
          ],
        })
      );

      expect(await countPackages(dorkHome, [{ projectPath: agentFolder }])).toBe(1);
    });
  });
});
