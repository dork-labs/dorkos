/** Real marketplace installation into a test-owned workspace, with only Git transport scripted. */
import { createHash } from 'node:crypto';
import { cp, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect } from 'vitest';
import type { FrontDoorStepUpHarness } from '../../../../routes/__tests__/front-door-step-up-harness.js';
import type { PackageCommandRetryInput } from '@dorkos/shared/schemas';
import { buildInstallerForTests } from '../../../marketplace/__tests__/installer-harness.js';
import { readProjectInstalls } from '../../../marketplace/lib/project-install-index.js';
import { ensureSnapshot } from '../../../extensions/pin/extension-snapshots.js';
import { installedPackageCommands } from '../../../marketplace/lib/installed-package-commands.js';
import { wirePackageCommandUploads } from '../../../../startup/steps/capability-wiring/package-command-uploads.js';
import { setPackageCommandSource } from '../../shared/package-commands/package-command-source.js';
import { readOpenCodePackageCommands } from '../messaging/package-command-catalog.js';
/**
 * Wire the runtimes' package-command source to the real install records and
 * snapshot store, as startup does.
 *
 * @param dorkHome - The test's data directory.
 * @returns Takes the source away again.
 */
export function wireInstalledPackageCommands(dorkHome: string): () => void {
  const unwireUploads = wirePackageCommandUploads();
  setPackageCommandSource({
    commandsIn: (projectRoot) =>
      installedPackageCommands(
        { dorkHome, snapshot: (root, digest) => ensureSnapshot(dorkHome, root, digest) },
        projectRoot
      ),
  });
  return () => {
    unwireUploads();
    setPackageCommandSource(undefined);
  };
}

export const PACKAGE = 'qa-hello';
export const COMMAND = 'qa-hello-cmd';
const COLLISION = 'qa-hello-collision';
const DESCRIPTION = 'Describe the fixture greeting';

/** Upload one made-up file through the authenticated browser route. */
export async function uploadCommandFixture(harness: FrontDoorStepUpHarness, workspace: string) {
  const bytes = Buffer.from('A made-up file for the greeting.');
  const response = await harness
    .call('post', '/api/uploads')
    .query({ cwd: workspace })
    .attach('files', bytes, 'ribbon.txt');
  expect(response.status).toBe(200);
  const filename: string = response.body.uploads[0].filename;
  return { filename, digest: createHash('sha256').update(bytes).digest('hex') };
}

/** Check the same receipt door for the signed-in person, an agent and a guest. */
export async function expectPrivateCommandInput(
  harness: FrontDoorStepUpHarness,
  historyPath: string,
  query: Record<string, string>,
  input: PackageCommandRetryInput
) {
  const get = () => harness.call('get', historyPath).query(query);
  const receipt = await get();
  expect(receipt.status).toBe(200);
  expect(receipt.headers['cache-control']).toBe('no-store');
  expect(receipt.body).toEqual({ messages: [], packageCommandRetry: input });
  expect((await get().set('x-dorkos-agent', 'fixture-agent')).status).toBe(404);
  expect((await get().unset('Cookie')).status).toBe(401);
}

export async function installFixture(
  root: string,
  dorkHome: string,
  workspace: string,
  revision: 1 | 2
) {
  const source = path.join(root, 'package-' + revision);
  const version = revision + '.0.0';
  const identity = { name: PACKAGE, version, description: 'Inert package command fixture' };
  await mkdir(path.join(source, '.dork'), { recursive: true });
  await mkdir(path.join(source, '.claude-plugin'));
  await mkdir(path.join(source, 'commands'));
  await writeFile(path.join(source, '.claude-plugin', 'plugin.json'), JSON.stringify(identity));
  await writeFile(
    path.join(source, '.dork', 'manifest.json'),
    JSON.stringify({
      ...identity,
      schemaVersion: 1,
      type: 'plugin',
      author: 'Fixture',
      license: 'MIT',
      layers: ['commands'],
    })
  );
  await writeFile(
    path.join(source, 'commands', 'cmd.md'),
    ['---', 'description: ' + DESCRIPTION, '---', 'Inert package greeting ' + revision].join('\n')
  );
  if (revision === 1) {
    await writeFile(path.join(source, 'commands', 'collision.md'), 'Inert conflicting package row');
  }

  const harness = buildInstallerForTests(dorkHome);
  const commitSha = revision.toString(16).padStart(40, '0');
  harness.spies.gitLookup.mockResolvedValue({ kind: 'found', commitSha, refName: 'HEAD' });
  harness.spies.gitFetch.mockImplementation(async ({ destDir }: { destDir: string }) => {
    await cp(source, destDir, { recursive: true });
    return commitSha;
  });
  const request = {
    name: PACKAGE,
    source: 'https://github.com/Dork-Labs/marketplace.git',
    projectPath: workspace,
  };
  const result =
    revision === 1
      ? await harness.installer.install(request)
      : await harness.installer.update(request);
  expect(result.ok).toBe(true);
  const records = await readProjectInstalls(dorkHome);
  expect(records).toEqual([
    expect.objectContaining({
      name: PACKAGE,
      projectPath: workspace,
      installRoot: result.installPath,
      commitSha,
      installDigest: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
    }),
  ]);
  wireInstalledPackageCommands(dorkHome);
  const catalog = await readOpenCodePackageCommands(workspace);
  expect(catalog.every((entry) => entry.revision === records[0]!.installDigest)).toBe(true);
  expect(catalog.map((entry) => entry.name)).toEqual(
    revision === 1 ? [COMMAND, COLLISION] : [COMMAND]
  );
  expect(catalog[0]).toMatchObject({
    description: DESCRIPTION,
    template: 'Inert package greeting ' + revision,
    projectRoot: workspace,
  });
  return catalog;
}
