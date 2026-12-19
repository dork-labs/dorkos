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
});
