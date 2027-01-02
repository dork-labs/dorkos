import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { minimalGitEnv } from '@dorkos/shared/safe-git';
import { spelledOut } from './fixtures/codex-seatbelt-glob.js';
import { codexPermissionProfile, codexProtectedConfig } from '../policy/protected-profile.js';
import { gitMetadataReadRules } from '../policy/git-metadata.js';
import { codexGlobLiteral } from '../policy/codex-path-keys.js';
import { explicitDenyKeys } from '../policy/expand-deep-globs.js';

const MODES = ['default', 'acceptEdits', 'bypassPermissions'];
const INSIDE_GIT = 'Codex can’t work inside a Git folder. Choose the project folder instead.';

const key = (file: string) => file.split(path.sep).join('/');
let root: string;
beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codex-git-policy-')));
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd,
    env: minimalGitEnv(),
    stdio: 'pipe',
  });
}

const rootsFor = (cwd: string) => ({
  cwd,
  home: path.join(root, 'home'),
  data: path.join(root, 'data'),
  accounts: [],
  agentFolders: [cwd],
  agentHomes: [],
});

async function render(cwd: string, mode = 'acceptEdits', writable: string[] = []) {
  const policy = { roots: rootsFor(cwd), writable };
  fs.mkdirSync(policy.roots.home, { recursive: true });
  fs.mkdirSync(policy.roots.data, { recursive: true });
  const config = await codexProtectedConfig(cwd, policy, { permissionMode: mode });
  const profiles = config.permissions as Record<string, { filesystem: Record<string, string> }>;
  return spelledOut(profiles[codexPermissionProfile({ permissionMode: mode })]!.filesystem);
}

// Explicit literal restrictions survive an ancestor's broader writable temporary root.
describe('Codex git metadata below Full (DOR-4485)', () => {
  it.each(['default', 'acceptEdits'])(
    'keeps an existing .git directory readable at %s',
    async (mode) => {
      const cwd = path.join(root, 'project');
      fs.mkdirSync(path.join(cwd, '.git'), { recursive: true });
      const files = await render(cwd, mode);
      expect(files[key(path.join(cwd, '.git'))]).toBe('read');
      expect(files[key(path.join(root, 'data', 'host.key'))]).toBe('deny');
      expect(files[cwd]).not.toBe('read');
    }
  );

  it('protects the worktree pointer, its git directory and the shared common directory from a subfolder', async () => {
    const main = path.join(root, 'main');
    const tree = path.join(root, 'tree');
    fs.mkdirSync(main);
    git(main, 'init', '-q', '--initial-branch=main');
    git(
      main,
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.test',
      'commit',
      '-q',
      '--allow-empty',
      '-m',
      'fixture'
    );
    git(main, 'worktree', 'add', '-q', '-b', 'side', tree);
    const cwd = path.join(tree, 'subfolder');
    fs.mkdirSync(cwd);
    const pointer = path.join(tree, '.git');
    const gitDir = fs.readFileSync(pointer, 'utf8').trim().slice('gitdir: '.length);
    const files = await render(cwd);
    for (const target of [pointer, gitDir, path.join(main, '.git')]) {
      expect(files[key(target)], target).toBe('read');
    }
  });

  it('protects existing metadata in an additional writable folder too', async () => {
    const cwd = path.join(root, 'desk');
    const grant = path.join(root, 'grant');
    fs.mkdirSync(cwd);
    fs.mkdirSync(path.join(grant, '.git'), { recursive: true });
    const files = await render(cwd, 'acceptEdits', [grant]);
    expect(files[key(path.join(grant, '.git'))]).toBe('read');
    expect(files[grant]).not.toBe('read');
    expect(files[cwd]).not.toBe('read');
  });

  it('protects both a temporary folder alias and its canonical spelling', async () => {
    const real = path.join(root, 'real');
    const alias = path.join(root, 'alias');
    fs.mkdirSync(path.join(real, '.git', 'x'), { recursive: true });
    fs.writeFileSync(path.join(real, '.git', 'x', '.credentials.json'), 'made-up');
    fs.symlinkSync(real, alias, process.platform === 'win32' ? 'junction' : 'dir');
    const files = await render(alias);
    expect(files[key(path.join(alias, '.git'))]).toBe('read');
    expect(files[key(path.join(real, '.git'))]).toBe('read');
    // On macOS the deep rule names each match exactly (DOR-4358).
    for (const dir of [alias, real])
      expect(
        files[
          key(
            process.platform === 'darwin'
              ? path.join(dir, '.git', 'x', '[.]credentials.json')
              : path.join(dir, '.git', '**', '.credentials*')
          )
        ]
      ).toBe('deny');
  });

  it('does not reopen metadata underneath a protected secret folder', async () => {
    const cwd = path.join(root, 'desk');
    const secret = path.join(root, 'home', '.ssh');
    const grant = path.join(secret, 'repository');
    fs.mkdirSync(cwd);
    fs.mkdirSync(path.join(grant, '.git'), { recursive: true });
    if (process.platform === 'linux') {
      await expect(render(cwd, 'acceptEdits', [grant])).rejects.toThrow(/Choose another folder/);
    } else {
      const files = await render(cwd, 'acceptEdits', [grant]);
      expect(files[key(secret)]).toBe('deny');
      expect(files[key(path.join(grant, '.git'))]).toBe('deny');
    }
  });

  it('starts at Full on Linux where Git files inside a protected folder refuse below it', async () => {
    const cwd = path.join(root, 'desk');
    const grant = path.join(root, 'home', '.ssh', 'repository');
    fs.mkdirSync(cwd);
    fs.mkdirSync(path.join(grant, '.git'), { recursive: true });
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { value: 'linux' });
    try {
      await expect(render(cwd, 'default', [grant])).rejects.toThrow(/protected folder on Linux/);
      expect((await render(cwd, 'bypassPermissions', [grant]))[':root']).toBe('write');
    } finally {
      Object.defineProperty(process, 'platform', platform);
    }
  });

  it('refuses Linux nested-denial mount conflicts below Full only, without dropping the secret denial', () => {
    const cwd = path.join(root, 'desk');
    const home = path.join(root, 'home');
    const grant = path.join(home, '.ssh', 'repository');
    fs.mkdirSync(path.join(cwd, '.git'), { recursive: true });
    fs.mkdirSync(path.join(grant, '.git'), { recursive: true });
    const roots = {
      cwd,
      home,
      data: path.join(root, 'data'),
      accounts: [],
      agentFolders: [cwd],
      agentHomes: [],
    };
    expect(
      gitMetadataReadRules([cwd], roots, { platform: 'linux' })[key(path.join(cwd, '.git'))]
    ).toBe('read');
    expect(() => gitMetadataReadRules([cwd, grant], roots, { platform: 'linux' })).toThrow(
      'Codex can’t keep Git files safe inside a protected folder on Linux. Choose another folder.'
    );
    // Full applies no Git rules, so nothing needs mounting there.
    const full = gitMetadataReadRules([cwd, grant], roots, { platform: 'linux', enforced: false });
    expect(full[key(path.join(grant, '.git'))]).toBe('deny');
    const mac = gitMetadataReadRules([cwd, grant], roots, { platform: 'darwin' });
    expect(mac[key(path.join(grant, '.git'))]).toBe('deny');
  });

  it('keeps a .git file that is not a pointer read-only and starts', async () => {
    const cwd = path.join(root, 'project');
    fs.mkdirSync(cwd);
    fs.writeFileSync(path.join(cwd, '.git'), 'not a git pointer');
    expect((await render(cwd))[key(path.join(cwd, '.git'))]).toBe('read');
  });

  it.each([
    '[client]',
    'site [old]',
    '{client}',
    // Windows cannot create names containing these characters.
    ...(process.platform === 'win32' ? [] : ['client*', 'client?']),
  ])(
    'protects metadata in a folder Codex would read as a pattern at every level: %s',
    async (name) => {
      const cwd = path.join(root, name);
      fs.mkdirSync(path.join(cwd, '.git'), { recursive: true });
      // Every glob character becomes a one-character class; a lone `]` is plain.
      const escaped = key(cwd).replace(/[*?[{}]/g, (char) => `[${char}]`);
      for (const mode of MODES) {
        // Linux below Full can't match an escaped glob as written, so it refuses there (DOR-4542).
        if (process.platform === 'linux' && mode !== 'bypassPermissions') {
          await expect(render(cwd, mode)).rejects.toThrow(/needs Full/);
          continue;
        }
        const files = await render(cwd, mode);
        // An exact path with glob characters takes the scoped spelling Codex reads as written.
        expect(files[key(path.join(cwd, '.git'))]).toEqual(
          mode === 'bypassPermissions' ? undefined : { '.': 'read' }
        );
        expect(files[`${escaped}/**/.credentials*`]).toBe('deny');
        expect(files[`${escaped}/.git/**/.credentials*`]).toBe('deny');
        expect(files[`${key(cwd)}/**/.credentials*`]).toBeUndefined();
      }
    }
  );

  // Pinned on every platform, so a Mac run covers the Linux rule too.
  it('refuses a glob over a pattern-character path only for Linux below Full', () => {
    expect(() => codexGlobLiteral('/x/site [old]', true)).toThrow(/needs Full/);
    expect(codexGlobLiteral('/x/site [old]', false)).toBe('/x/site [[]old]');
    expect(codexGlobLiteral('/x/site', true)).toBe('/x/site');
  });

  it.skipIf(process.platform === 'win32')(
    'refuses a folder with a backslash at every level, and not its look-alike',
    async () => {
      // Codex reads a backslash in a glob as an escape: `a\b/**/.env` would guard `ab`.
      const cwd = path.join(root, 'a\\b');
      const lookalike = path.join(root, 'ab');
      for (const dir of [cwd, lookalike]) fs.mkdirSync(dir);
      fs.writeFileSync(path.join(lookalike, '.env'), 'made-up');
      // On macOS the deep rule names each match instead (DOR-4358).
      const guard =
        process.platform === 'darwin'
          ? explicitDenyKeys(`${key(lookalike)}/.env`, false)![0]!
          : `${key(lookalike)}/**/.env`;
      for (const mode of MODES) {
        await expect(render(cwd, mode)).rejects.toThrow(
          'Codex can’t protect a folder with a backslash in its path. Choose another folder.'
        );
        expect((await render(lookalike, mode))[guard]).toBe('deny');
      }
    }
  );

  it('on Linux, refuses a folder Codex would read as a pattern below Full only', async () => {
    const cwd = path.join(root, 'site [old]');
    const plain = path.join(root, 'plain');
    for (const dir of [cwd, plain]) fs.mkdirSync(path.join(dir, '.git'), { recursive: true });
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { value: 'linux' });
    try {
      for (const mode of ['default', 'acceptEdits'])
        await expect(render(cwd, mode)).rejects.toThrow(
          'On Linux, Codex needs Full for a folder with * ? [ ] { } in its path.'
        );
      expect((await render(cwd, 'bypassPermissions'))[':root']).toBe('write');
      expect((await render(plain, 'acceptEdits'))[key(path.join(plain, '.git'))]).toBe('read');
      // Without a repository: the folder's own secret globs refuse alone.
      const bare = path.join(root, 'bare [old]');
      fs.mkdirSync(bare);
      await expect(render(bare, 'default')).rejects.toThrow(/needs Full/);
    } finally {
      Object.defineProperty(process, 'platform', platform);
    }
  });

  it('starts a worktree whose git folder is gone at every level, keeping its pointer read-only', async () => {
    const cwd = path.join(root, 'tree');
    fs.mkdirSync(cwd);
    const pointer = path.join(cwd, '.git');
    // Outside the temporary folders Edit can write, as a moved main checkout is.
    const gone = path.join(path.parse(root).root, `dor-4542-gone-${path.basename(root)}`, 'tree');
    fs.writeFileSync(pointer, `gitdir: ${gone}\n`);
    for (const mode of MODES) {
      const files = await render(cwd, mode);
      expect(files[key(pointer)]).toBe(mode === 'bypassPermissions' ? undefined : 'read');
      expect(files[key(gone)]).toBeUndefined();
    }
    // Repaired mid-session: the next render, which every turn's load fingerprint
    // takes, protects the restored git folder too.
    const restored = path.join(root, 'main', '.git', 'worktrees', 'tree');
    fs.writeFileSync(pointer, `gitdir: ${restored}\n`);
    expect((await render(cwd, 'default'))[key(restored)]).toBeUndefined();
    fs.mkdirSync(restored, { recursive: true });
    expect((await render(cwd, 'default'))[key(restored)]).toBe('read');
  });

  it('refuses at Edit only a worktree whose missing git folder this chat could create', async () => {
    const cwd = path.join(root, 'tree');
    fs.mkdirSync(cwd);
    fs.writeFileSync(path.join(cwd, '.git'), 'gitdir: ./restorable\n');
    await expect(render(cwd, 'acceptEdits')).rejects.toThrow(
      'This worktree’s Git folder is missing. Repair the worktree, or choose another folder.'
    );
    for (const mode of ['default', 'bypassPermissions'])
      await expect(render(cwd, mode)).resolves.toBeDefined();
    // A missing folder outside every writable folder can't be made by a command.
    expect(() =>
      gitMetadataReadRules([cwd], rootsFor(cwd), { writable: [path.join(root, 'other')] })
    ).not.toThrow();
  });

  it.each(MODES)('still refuses a folder inside a .git folder at %s', async (mode) => {
    const cwd = path.join(root, 'project', '.git', 'worktrees', 'side');
    fs.mkdirSync(cwd, { recursive: true });
    await expect(render(cwd, mode)).rejects.toThrow(INSIDE_GIT);
  });

  it('protects a git pointer target without a worktree common-directory marker', async () => {
    const cwd = path.join(root, 'submodule');
    const metadata = path.join(root, 'module-data');
    fs.mkdirSync(cwd);
    fs.mkdirSync(metadata);
    fs.writeFileSync(path.join(cwd, '.git'), 'gitdir: ../module-data\n');
    const files = await render(cwd);
    expect(files[key(path.join(cwd, '.git'))]).toBe('read');
    expect(files[key(metadata)]).toBe('read');
  });

  it('refuses a common-directory marker that exists but cannot be read as a file', async () => {
    const cwd = path.join(root, 'tree');
    const metadata = path.join(root, 'metadata');
    fs.mkdirSync(cwd);
    fs.mkdirSync(path.join(metadata, 'commondir'), { recursive: true });
    fs.writeFileSync(path.join(cwd, '.git'), 'gitdir: ../metadata\n');
    await expect(render(cwd)).rejects.toThrow(
      'Codex can’t read this folder’s Git files. Choose another folder.'
    );
  });

  it('protects the folder a pointer leads to through a link, and refuses a name it can’t read', async () => {
    const cwd = path.join(root, 'tree');
    const metadata = path.join(root, 'far', 'metadata');
    for (const dir of [cwd, metadata, path.join(root, 'far', 'away')]) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.symlinkSync(path.join(root, 'far', 'away'), path.join(cwd, 'link'));
    fs.writeFileSync(path.join(cwd, '.git'), 'gitdir: link/../metadata\n');
    expect((await render(cwd))[key(metadata)]).toBe('read');
    for (const name of [Buffer.from('../far/metadata\0x'), Buffer.from([0x61, 0xff])]) {
      fs.writeFileSync(path.join(cwd, '.git'), Buffer.concat([Buffer.from('gitdir: '), name]));
      await expect(render(cwd)).rejects.toThrow(
        'Codex can’t read this folder’s Git files. Choose another folder.'
      );
    }
  });

  it('protects the shared folder behind a .git that is a link', async () => {
    const cwd = path.join(root, 'tree');
    const linked = path.join(root, 'main', '.git', 'worktrees', 'tree');
    for (const dir of [cwd, linked]) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(linked, 'commondir'), '../..\n');
    fs.symlinkSync(
      linked,
      path.join(cwd, '.git'),
      process.platform === 'win32' ? 'junction' : 'dir'
    );
    const files = await render(cwd);
    expect(files[key(linked)]).toBe('read');
    expect(files[key(path.join(root, 'main', '.git'))]).toBe('read');
    // One this chat could create refuses, as it does behind a `.git` file.
    fs.writeFileSync(path.join(linked, 'commondir'), `${path.join(cwd, 'gone')}\n`);
    await expect(render(cwd)).rejects.toThrow('This worktree’s Git folder is missing.');
  });

  it.skipIf(process.platform === 'win32')(
    'answers when a shared folder’s common-directory marker is a pipe',
    async () => {
      const cwd = path.join(root, 'tree');
      const shared = path.join(root, 'main', '.git');
      const linked = path.join(shared, 'worktrees', 'tree');
      for (const dir of [cwd, linked]) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(linked, 'commondir'), '../..\n');
      fs.writeFileSync(path.join(cwd, '.git'), `gitdir: ${linked}\n`);
      execFileSync('mkfifo', [path.join(shared, 'commondir')]);
      await expect(render(cwd)).rejects.toThrow(
        'Codex can’t read this folder’s Git files. Choose another folder.'
      );
    }
  );

  it('leaves Full git writes and a non-repository folder alone', async () => {
    const cwd = path.join(root, 'project');
    fs.mkdirSync(cwd);
    expect((await render(cwd))[path.join(cwd, '.git')]).toBeUndefined();
    fs.mkdirSync(path.join(cwd, '.git'));
    const full = await render(cwd, 'bypassPermissions');
    expect(full[key(path.join(cwd, '.git'))]).not.toBe('read');
    expect(full[':root']).toBe('write');
    expect(full[key(path.join(root, 'data', 'host.key'))]).toBe('deny');
  });
});

// Another process (a sandbox's mount point under a shared /tmp) can make a `.git`
// folder and remove it a moment later, between discovery and the later checks.
describe('a .git folder that vanishes mid-check', () => {
  afterEach(() => vi.restoreAllMocks());

  /** Remove `removed` (by default `target`) the first time `method` sees `target`, then run the real call. */
  function vanishOn<T extends object>(
    owner: T,
    method: keyof T,
    target: string,
    removed = target
  ): void {
    const real = owner[method] as (...args: unknown[]) => unknown;
    let gone = false;
    vi.spyOn(owner, method as never).mockImplementation(((...args: unknown[]) => {
      if (!gone && args[0] === target) {
        gone = true;
        fs.rmSync(removed, { recursive: true, force: true });
      }
      return real.apply(owner, args);
    }) as never);
  }

  it('keeps the turn and its rule when the folder is gone before the folder check', async () => {
    const cwd = path.join(root, 'project');
    const gitDir = path.join(cwd, '.git');
    fs.mkdirSync(gitDir, { recursive: true });
    vanishOn(fs, 'statSync', key(gitDir));
    const files = await render(cwd);
    expect(files[key(gitDir)]).toBe('read');
  });

  it('skips a folder that is gone before its real path is read', () => {
    const cwd = path.join(root, 'project');
    const gitDir = path.join(cwd, '.git');
    fs.mkdirSync(gitDir, { recursive: true });
    vanishOn(fs.realpathSync, 'native', gitDir);
    expect(gitMetadataReadRules([cwd], rootsFor(cwd))).not.toHaveProperty(key(gitDir));
  });

  it('skips a folder whose common-directory marker is gone before it is read', () => {
    const cwd = path.join(root, 'project');
    const gitDir = path.join(cwd, '.git');
    const common = path.join(gitDir, 'commondir');
    fs.mkdirSync(gitDir, { recursive: true });
    fs.writeFileSync(common, '.\n');
    vanishOn(fs, 'readFileSync', common, gitDir);
    expect(gitMetadataReadRules([cwd], rootsFor(cwd))).not.toHaveProperty(key(gitDir));
  });
});
