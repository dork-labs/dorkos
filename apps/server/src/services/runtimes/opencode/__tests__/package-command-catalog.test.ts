import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cp, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { noopLogger } from '@dorkos/shared/logger';
import { initBoundary } from '../../../../lib/boundary.js';
import { buildInstallerForTests } from '../../../marketplace/__tests__/installer-harness.js';
import { UninstallFlow } from '../../../marketplace/flows/uninstall/uninstall.js';
import { readProjectInstalls } from '../../../marketplace/lib/project-install-index.js';
import { readVerifiedInstallText } from '../../../marketplace/lib/install-digest.js';
import { snapshotRootOf } from '../../../extensions/pin/extension-snapshots.js';
import { readOpenCodePackageCommands } from '../messaging/package-command-catalog.js';
import { wireInstalledPackageCommands } from './installed-command-package-fixture.js';

const SOURCE = 'https://github.com/Dork-Labs/marketplace.git';

describe('the OpenCode installed package command catalog', () => {
  let root: string;
  let dorkHome: string;
  let workspaceA: string;
  let workspaceB: string;
  let revision: number;
  let unwire: () => void;

  beforeEach(async () => {
    root = await realpath(await mkdtemp(path.join(tmpdir(), 'opencode-installed-commands-')));
    dorkHome = path.join(root, 'dork');
    workspaceA = path.join(root, 'workspace-a');
    workspaceB = path.join(root, 'workspace-b');
    revision = 0;
    await Promise.all([dorkHome, workspaceA, workspaceB].map((dir) => mkdir(dir)));
    vi.stubEnv('DORK_HOME', dorkHome);
    vi.stubEnv('HOME', root);
    await initBoundary(root);
    unwire = wireInstalledPackageCommands(dorkHome);
  });

  afterEach(async () => {
    unwire();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  });

  async function install(
    workspace: string,
    name: string,
    commands: Record<string, string | Buffer>,
    version = '1.0.0'
  ) {
    const commitSha = (++revision).toString(16).padStart(40, '0');
    const fixture = path.join(root, `source-${revision}`);
    await mkdir(path.join(fixture, '.dork'), { recursive: true });
    await mkdir(path.join(fixture, 'commands'));
    await mkdir(path.join(fixture, '.claude-plugin'));
    await writeFile(
      path.join(fixture, '.claude-plugin', 'plugin.json'),
      JSON.stringify({ name, version, description: 'Inert command fixture' })
    );
    await writeFile(
      path.join(fixture, '.dork', 'manifest.json'),
      JSON.stringify({
        schemaVersion: 1,
        name,
        version,
        type: 'plugin',
        description: 'Inert command fixture',
        author: 'Fixture',
        license: 'MIT',
        layers: ['commands'],
      })
    );
    await Promise.all(
      Object.entries(commands).map(([leaf, markdown]) =>
        writeFile(path.join(fixture, 'commands', `${leaf}.md`), markdown)
      )
    );
    const harness = buildInstallerForTests(dorkHome);
    harness.spies.gitLookup.mockResolvedValue({ kind: 'found', commitSha, refName: 'HEAD' });
    harness.spies.gitFetch.mockImplementation(
      async (req: { destDir: string; commitSha: string }) => {
        await cp(fixture, req.destDir, { recursive: true });
        return req.commitSha;
      }
    );
    const result = await harness.installer.install({
      name,
      source: SOURCE,
      projectPath: workspace,
    });
    expect(result.ok).toBe(true);
    return result.installPath;
  }

  it('returns installed name, description and exact template in a plain workspace', async () => {
    expect(await readOpenCodePackageCommands(workspaceA)).toEqual([]);
    expect(await readOpenCodePackageCommands(undefined)).toEqual([]);

    const template = 'QA_HELLO_FROM_INSTALLED_COMMAND $ARGUMENTS\n';
    const installPath = await install(workspaceA, 'qa-hello', {
      cmd: '---\ndescription: "Hello from QA"\nallowed-tools: []\n---\n' + template,
    });
    const records = await readProjectInstalls(dorkHome);
    expect(records).toHaveLength(1);
    const receipt = records[0]!;
    expect(receipt).toMatchObject({
      projectPath: workspaceA,
      installRoot: installPath,
      name: 'qa-hello',
      installDigest: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
    });
    expect(await readOpenCodePackageCommands(workspaceA)).toEqual([
      {
        name: 'qa-hello-cmd',
        packageName: 'qa-hello',
        command: 'cmd',
        description: 'Hello from QA',
        template,
        projectRoot: workspaceA,
        revision: receipt.installDigest,
      },
    ]);
  });

  it('answers no commands while nothing wires the source, as on an agent computer', async () => {
    await install(workspaceA, 'qa-hello', { cmd: 'Wired only' });
    expect(await readOpenCodePackageCommands(workspaceA)).toHaveLength(1);
    unwire();
    expect(await readOpenCodePackageCommands(workspaceA)).toEqual([]);
  });

  it('ignores authored command files in a workspace without an install receipt', async () => {
    const directory = path.join(workspaceA, '.opencode', 'commands');
    await mkdir(directory, { recursive: true });
    await writeFile(path.join(directory, 'authored.md'), 'Authored only');
    expect(await readOpenCodePackageCommands(workspaceA)).toEqual([]);
  });

  it('maps a nested Git directory to its own root and keeps a sibling worktree marker separate', async () => {
    await mkdir(path.join(workspaceA, '.git'));
    await writeFile(
      path.join(workspaceB, '.git'),
      `gitdir: ${workspaceA}/.git/worktrees/separate\n`
    );
    const nested = path.join(workspaceA, 'nested');
    await mkdir(nested);
    const installPath = await install(workspaceA, 'qa-hello', { cmd: 'Workspace A' });
    const unproven = path.join(workspaceB, '.dork/plugins/qa-hello');
    await mkdir(path.dirname(unproven), { recursive: true });
    await cp(installPath, unproven, { recursive: true });

    expect(await readOpenCodePackageCommands(nested)).toMatchObject([
      { name: 'qa-hello-cmd', template: 'Workspace A', projectRoot: workspaceA },
    ]);
    expect(await readOpenCodePackageCommands(workspaceB)).toEqual([]);

    await install(workspaceB, 'qa-other', { cmd: 'Workspace B' });
    expect(await readOpenCodePackageCommands(workspaceB)).toMatchObject([
      { name: 'qa-other-cmd', template: 'Workspace B', projectRoot: workspaceB },
    ]);
    expect(await readOpenCodePackageCommands(nested)).toHaveLength(1);
  });

  it('omits both contributors to a flat collision and orders unique names', async () => {
    await install(workspaceA, 'qa-hello', { zed: 'Last', cmd: 'Collision one', alpha: 'First' });
    expect((await readOpenCodePackageCommands(workspaceA)).map(({ name }) => name)).toEqual([
      'qa-hello-alpha',
      'qa-hello-cmd',
      'qa-hello-zed',
    ]);
    await install(workspaceA, 'qa', { 'hello-cmd': 'Collision two', solo: 'Middle' });
    expect((await readOpenCodePackageCommands(workspaceA)).map(({ name }) => name)).toEqual([
      'qa-hello-alpha',
      'qa-hello-zed',
      'qa-solo',
    ]);
  });

  it('binds the exact snapshot command bytes to the install digest', async () => {
    await install(workspaceA, 'qa-hello', { cmd: 'First' });
    const [entry] = await readOpenCodePackageCommands(workspaceA);
    expect(entry?.template).toBe('First');
    const installDigest = entry!.revision;
    const snapshotRoot = snapshotRootOf(dorkHome, installDigest)!;
    const isCommand = (relative: string) => relative === 'commands/cmd.md';
    expect(await readVerifiedInstallText(snapshotRoot, installDigest, isCommand)).toEqual(
      new Map([['commands/cmd.md', 'First']])
    );
    await writeFile(path.join(snapshotRoot, 'commands', 'cmd.md'), 'Other');
    expect(await readVerifiedInstallText(snapshotRoot, installDigest, isCommand)).toBeNull();
    expect(await readOpenCodePackageCommands(workspaceA)).toMatchObject([
      { name: 'qa-hello-cmd', template: 'First' },
    ]);
  });

  it('checks original command bytes before decoding UTF-8 for display', async () => {
    const text = 'Crème brûlée \uFFFD\n';
    const commandBytes = (byte: number) =>
      Buffer.concat([Buffer.from('Crème brûlée '), Buffer.from([byte, 0x0a])]);
    const installed = commandBytes(0xff);
    const replacement = commandBytes(0xfe);
    expect(installed.toString('utf8')).toBe(text);
    expect(replacement.toString('utf8')).toBe(text);

    await install(workspaceA, 'qa-hello', { cmd: installed });
    const [entry] = await readOpenCodePackageCommands(workspaceA);
    expect(entry?.template).toBe(text);
    const installDigest = entry!.revision;
    const snapshotRoot = snapshotRootOf(dorkHome, installDigest)!;

    await writeFile(path.join(snapshotRoot, 'commands', 'cmd.md'), replacement);
    const isCommand = (relative: string) => relative === 'commands/cmd.md';
    expect(await readVerifiedInstallText(snapshotRoot, installDigest, isCommand)).toBeNull();
  });

  it('refreshes after a real replacement and excludes changed or uninstalled bytes', async () => {
    const content = (text: string) => ({ cmd: text });
    const installPath = await install(workspaceA, 'qa-hello', content('Old'), '1.0.0');
    const [original] = await readOpenCodePackageCommands(workspaceA);
    expect(original?.template).toBe('Old');
    const file = path.join(installPath, 'commands', 'cmd.md');
    await writeFile(file, 'Edited after installation');
    expect(await readOpenCodePackageCommands(workspaceA)).toEqual([]);

    await install(workspaceA, 'qa-hello', content('New'), '2.0.0');
    const [replacement] = await readOpenCodePackageCommands(workspaceA);
    expect(replacement?.template).toBe('New');
    expect(replacement?.revision).not.toBe(original?.revision);

    const uninstall = new UninstallFlow({
      dorkHome,
      extensionManager: {
        get: vi.fn(),
        disable: vi.fn().mockResolvedValue(undefined),
        forgetRunApproval: vi.fn().mockResolvedValue(undefined),
      },
      adapterManager: { removeAdapter: vi.fn() },
      logger: noopLogger,
    });
    await uninstall.uninstall({ name: 'qa-hello', projectPath: workspaceA });
    expect(await readProjectInstalls(dorkHome)).toEqual([]);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, 'New');
    expect(await readOpenCodePackageCommands(workspaceA)).toEqual([]);
  });
});
