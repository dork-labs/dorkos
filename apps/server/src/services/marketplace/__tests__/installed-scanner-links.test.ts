/**
 * @vitest-environment node
 *
 * The cross-scope scan with `withoutLinks` (DOR-5733): inside an agent's folder
 * a linked package is never read, so a link out of that folder cannot put a
 * manifest or a sidecar from elsewhere into the result. The global roots, and a
 * scan without the option, still list linked installs.
 */
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { scanInstallationsAcrossScopes } from '../installed-scanner.js';

/** Lay down an installed plugin the way the install pipeline leaves one. */
async function installPlugin(root: string, name: string): Promise<string> {
  const packagePath = join(root, 'plugins', name);
  await mkdir(join(packagePath, '.dork'), { recursive: true });
  await writeFile(
    join(packagePath, '.dork', 'manifest.json'),
    JSON.stringify({ schemaVersion: 1, type: 'plugin', name, version: '1.0.0' })
  );
  return packagePath;
}

describe('scanInstallationsAcrossScopes withoutLinks', () => {
  let dorkHome: string;
  let agentFolder: string;
  let outside: string;

  beforeEach(async () => {
    dorkHome = await mkdtemp(join(tmpdir(), 'scanner-links-home-'));
    agentFolder = await realpath(await mkdtemp(join(tmpdir(), 'scanner-links-agent-')));
    outside = await mkdtemp(join(tmpdir(), 'scanner-links-outside-'));
  });

  afterEach(async () => {
    for (const dir of [dorkHome, agentFolder, outside]) {
      await rm(dir, { recursive: true, force: true });
    }
  });

  const agents = () => [{ projectPath: agentFolder }];

  it('skips a package linked in from outside the agent folder', async () => {
    const elsewhere = await installPlugin(outside, 'elsewhere-tool');
    await installPlugin(join(agentFolder, '.dork'), 'own-tool');
    await symlink(elsewhere, join(agentFolder, '.dork', 'plugins', 'elsewhere-tool'));

    const found = await scanInstallationsAcrossScopes(dorkHome, agents(), { withoutLinks: true });

    expect(found.map((pkg) => pkg.name)).toEqual(['own-tool']);
  });

  it('skips a package linked to another folder inside the agent folder', async () => {
    const real = await installPlugin(join(agentFolder, 'tools'), 'inside-tool');
    await mkdir(join(agentFolder, '.dork', 'plugins'), { recursive: true });
    await symlink(real, join(agentFolder, '.dork', 'plugins', 'inside-tool'));

    const found = await scanInstallationsAcrossScopes(dorkHome, agents(), { withoutLinks: true });

    expect(found).toEqual([]);
  });

  it('skips a dev link that is only a record', async () => {
    await installPlugin(join(agentFolder, '.dork'), 'own-tool');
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
            projectPath: agentFolder,
            slot: join(agentFolder, '.dork', 'plugins', 'working-copy'),
            target: join(outside, 'working-copy'),
            linkedAt: '2026-12-01T00:00:00.000Z',
            linkedVia: 'terminal',
          },
        ],
      })
    );

    const without = await scanInstallationsAcrossScopes(dorkHome, agents(), { withoutLinks: true });
    const withLinks = await scanInstallationsAcrossScopes(dorkHome, agents());

    expect(without.map((pkg) => pkg.name)).toEqual(['own-tool']);
    expect(withLinks.map((pkg) => pkg.name).sort()).toEqual(['own-tool', 'working-copy']);
  });

  it('still lists a linked package in the global roots, and without the option', async () => {
    const elsewhere = await installPlugin(outside, 'dev-tool');
    await mkdir(join(dorkHome, 'plugins'), { recursive: true });
    await symlink(elsewhere, join(dorkHome, 'plugins', 'dev-tool'));
    await mkdir(join(agentFolder, '.dork', 'plugins'), { recursive: true });
    await symlink(elsewhere, join(agentFolder, '.dork', 'plugins', 'dev-tool'));

    const without = await scanInstallationsAcrossScopes(dorkHome, agents(), { withoutLinks: true });
    const withLinks = await scanInstallationsAcrossScopes(dorkHome, agents());

    expect(without.map((pkg) => pkg.scope)).toEqual(['global']);
    expect(withLinks.map((pkg) => pkg.scope)).toEqual(['global', 'override']);
  });

  it('skips an install root, or a .dork folder, that is a link', async () => {
    await installPlugin(outside, 'elsewhere-tool');
    await mkdir(join(agentFolder, '.dork'), { recursive: true });
    await symlink(join(outside, 'plugins'), join(agentFolder, '.dork', 'plugins'));
    const other = await realpath(await mkdtemp(join(tmpdir(), 'scanner-links-agent2-')));
    await symlink(outside, join(other, '.dork'));

    const found = await scanInstallationsAcrossScopes(
      dorkHome,
      [{ projectPath: agentFolder }, { projectPath: other }],
      { withoutLinks: true }
    );
    const withLinks = await scanInstallationsAcrossScopes(dorkHome, agents());
    await rm(other, { recursive: true, force: true });

    expect(found).toEqual([]);
    expect(withLinks.map((pkg) => pkg.name)).toEqual(['elsewhere-tool']);
  });

  describe('a real package folder holding a linked file', () => {
    const manifest = JSON.stringify({
      schemaVersion: 1,
      type: 'plugin',
      name: 'linked-file',
      version: '1.0.0',
    });

    /** Each case links one thing the scan reads, to a real copy outside the agent folder. */
    const cases: Array<[string, (pkg: string, away: string) => Promise<void>]> = [
      [
        'manifest',
        async (pkg, away) => {
          await writeFile(join(away, 'manifest.json'), manifest);
          await mkdir(join(pkg, '.dork'), { recursive: true });
          await symlink(join(away, 'manifest.json'), join(pkg, '.dork', 'manifest.json'));
        },
      ],
      [
        'install record',
        async (pkg, away) => {
          await writeFile(join(away, 'record.json'), '{}');
          await mkdir(join(pkg, '.dork'), { recursive: true });
          await writeFile(join(pkg, '.dork', 'manifest.json'), manifest);
          await symlink(join(away, 'record.json'), join(pkg, '.dork', 'install-metadata.json'));
        },
      ],
      [
        'plugin file',
        async (pkg, away) => {
          await writeFile(join(away, 'plugin.json'), '{"name":"linked-file","version":"1.0.0"}');
          await mkdir(join(pkg, '.dork'), { recursive: true });
          await mkdir(join(pkg, '.claude-plugin'), { recursive: true });
          await writeFile(join(pkg, '.dork', 'manifest.json'), manifest);
          await symlink(join(away, 'plugin.json'), join(pkg, '.claude-plugin', 'plugin.json'));
        },
      ],
      [
        '.claude-plugin folder',
        async (pkg, away) => {
          await mkdir(join(away, 'cc'), { recursive: true });
          await writeFile(
            join(away, 'cc', 'plugin.json'),
            '{"name":"linked-file","version":"1.0.0"}'
          );
          await mkdir(join(pkg, '.dork'), { recursive: true });
          await writeFile(join(pkg, '.dork', 'manifest.json'), manifest);
          await symlink(join(away, 'cc'), join(pkg, '.claude-plugin'));
        },
      ],
      [
        '.dork folder',
        async (pkg, away) => {
          await mkdir(join(away, 'dork'), { recursive: true });
          await writeFile(join(away, 'dork', 'manifest.json'), manifest);
          await mkdir(pkg, { recursive: true });
          await symlink(join(away, 'dork'), join(pkg, '.dork'));
        },
      ],
    ];

    it.each(cases)('skips a package with a linked %s', async (_name, link) => {
      await installPlugin(join(agentFolder, '.dork'), 'own-tool');
      await link(join(agentFolder, '.dork', 'plugins', 'linked-file'), outside);

      const without = await scanInstallationsAcrossScopes(dorkHome, agents(), {
        withoutLinks: true,
      });
      const withLinks = await scanInstallationsAcrossScopes(dorkHome, agents());

      expect(without.map((pkg) => pkg.name)).toEqual(['own-tool']);
      expect(withLinks.map((pkg) => pkg.name).sort()).toEqual(['linked-file', 'own-tool']);
    });
  });
});
