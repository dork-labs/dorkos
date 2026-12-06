import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { resolveWindowsNpm } from '../windows-npm.js';

async function install(directory: string) {
  const node = path.join(directory, 'node.exe');
  const cli = path.join(directory, 'node_modules', 'npm', 'bin', 'npm-cli.js');
  await mkdir(path.dirname(cli), { recursive: true });
  await Promise.all([writeFile(node, 'fixture node'), writeFile(cli, 'fixture npm')]);
  return { node, cli };
}

it('keeps the Node distribution and its npm together through a version-manager junction', async ({
  onTestFinished,
}) => {
  const home = await realpath(await mkdtemp(path.join(tmpdir(), 'managed-node-')));
  onTestFinished(() => rm(home, { recursive: true, force: true }));
  const selected = path.join(home, 'Node Install', 'v24');
  const pair = await install(selected);
  const junction = path.join(home, 'current');
  await symlink(selected, junction, 'junction');
  const other = path.join(home, 'another install');
  await install(other);

  await expect(
    resolveWindowsNpm(path.join(junction, 'node.exe'), { Path: other })
  ).resolves.toEqual(pair);
  // A server hosted by Electron selects a real Node installation from the projected PATH.
  await expect(resolveWindowsNpm(null, { Path: `"${junction}"` })).resolves.toEqual(pair);
});

it('skips incomplete installations without combining a Node and npm from different folders', async ({
  onTestFinished,
}) => {
  const home = await realpath(await mkdtemp(path.join(tmpdir(), 'managed-node-')));
  onTestFinished(() => rm(home, { recursive: true, force: true }));
  const host = path.join(home, 'node.exe');
  await writeFile(host, 'standalone node');
  const npmOnly = path.join(home, 'global npm');
  const standalone = await install(npmOnly);
  await rm(standalone.node);
  const env = { PATH: ['', '.', npmOnly].join(path.delimiter) };

  await expect(resolveWindowsNpm(host, env)).resolves.toBeNull();
  const complete = path.join(home, 'system node');
  const pair = await install(complete);
  await expect(
    resolveWindowsNpm(host, { PATH: [env.PATH, complete].join(path.delimiter) })
  ).resolves.toEqual(pair);
});
