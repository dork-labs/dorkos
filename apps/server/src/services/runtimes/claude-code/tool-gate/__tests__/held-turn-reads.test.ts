/**
 * What a held turn may read unasked (DOR-3204, Security S1–S3): only inside its folders with
 * symlinks followed, and only through a plain read-only command that hides no path and writes
 * nothing.
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { fileReadStaysInside, isPlainReadCommand } from '../held-turn-reads.js';

let folder: string;
let outside: string;

beforeAll(() => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'held-reads-'));
  outside = fs.mkdtempSync(path.join(os.tmpdir(), 'held-outside-'));
  fs.writeFileSync(path.join(outside, 'secret'), 'x');
  fs.mkdirSync(path.join(folder, 'src'));
  fs.writeFileSync(path.join(folder, 'README.md'), 'x');
  // A cloned repo can carry a symlink like this one.
  fs.symlinkSync(outside, path.join(folder, 'away'));
  // Links that only a lower folder holds, some named like an option or a number.
  fs.mkdirSync(path.join(folder, 'odd'));
  for (const name of ['-n', '-p', '--', '5', 'x']) {
    fs.symlinkSync(path.join(outside, 'secret'), path.join(folder, 'odd', name));
  }
  fs.symlinkSync(outside, path.join(folder, 'src', 'only'));
});

afterAll(() => {
  fs.rmSync(folder, { recursive: true, force: true });
  fs.rmSync(outside, { recursive: true, force: true });
});

const reads = (tool: string, input: Record<string, unknown>) =>
  fileReadStaysInside(tool, input, { cwd: folder, shellCwd: folder, roots: [folder] });
const plain = (command: string, shellCwd?: string) =>
  isPlainReadCommand(command, { cwd: folder, shellCwd, roots: [folder] });

describe('a file tool’s read', () => {
  it('stays inside when its path does, a file not made yet included', () => {
    expect(reads('Read', { file_path: path.join(folder, 'README.md') })).toBe(true);
    expect(reads('Read', { file_path: 'src/not-yet.ts' })).toBe(true);
    expect(reads('Glob', { pattern: 'src/**/*.ts' })).toBe(true);
  });

  it('leaves through a symlink inside the folder', () => {
    expect(reads('Read', { file_path: 'away/secret' })).toBe(false);
    expect(reads('Read', { file_path: path.join(folder, 'away', 'secret') })).toBe(false);
    expect(reads('Grep', { pattern: 'x', path: 'away' })).toBe(false);
    expect(reads('Glob', { pattern: 'away/**' })).toBe(false);
    expect(reads('Glob', { pattern: 'only/*', path: path.join(folder, 'src') })).toBe(false);
  });

  it('is read as the tool opens it', () => {
    for (const gap of [' ', '\t', '\u00a0']) {
      expect(reads('Grep', { pattern: 'x', path: `${gap}${outside}` })).toBe(false);
      expect(reads('Grep', { pattern: 'x', path: `src${gap}` })).toBe(false);
      expect(reads('Glob', { pattern: '*', path: `${gap}${outside}` })).toBe(false);
    }
  });

  it('needs a full path where the shell’s folder is not known', () => {
    const unknown = (input: Record<string, unknown>) =>
      fileReadStaysInside('Grep', { pattern: 'x', ...input }, { cwd: folder, roots: [folder] });
    expect(unknown({ path: path.join(folder, 'src') })).toBe(true);
    expect(unknown({ path: 'src' })).toBe(false);
    expect(unknown({})).toBe(false);
  });
});

describe('a plain read-only command', () => {
  it('runs unasked inside the folder', () => {
    for (const command of [
      'ls -la src',
      'cat README.md',
      'head -50 README.md',
      'tail -n 20 README.md',
      'wc -l README.md',
      'grep -rn todo src',
      'grep -rn "todo" --include "*.ts" src',
      'find . -name "*.ts" -maxdepth 2',
      'du -sh src',
      'git status',
      'git log --oneline -20',
      'git diff --stat',
    ]) {
      expect(plain(command), command).toBe(true);
    }
  });

  it('is not one when it reads through a symlink, or follows them', () => {
    for (const command of [
      'cat away/secret',
      'ls away',
      'grep -R x .',
      'grep -rS x .',
      'find -L . -name x',
      'find . -follow',
      'ls -L away',
      'du -L .',
      'stat -L away',
    ]) {
      expect(plain(command), command).toBe(false);
    }
  });

  it('is not one when an option hides an absolute or home path', () => {
    for (const command of [
      'grep -r --exclude-from=/etc/passwd x',
      'grep -f/etc/passwd x',
      'grep --file=/etc/passwd x',
      'cat /etc/passwd',
      `cat ${path.join(outside, 'secret')}`,
    ]) {
      expect(plain(command), command).toBe(false);
    }
  });

  it('reads options and paths by the command’s own list', () => {
    const odd = path.join(folder, 'odd');
    for (const command of [
      // An option that takes a file, in each form.
      'grep --file=x README.md',
      'grep -fx README.md',
      'grep -f x README.md',
      'grep -nfx README.md',
      'grep --exclude-from=x -r todo src',
      'wc --files0-from=x',
      'du --files0-from=x',
      'git log -Ox',
      'git diff -Ox',
      'git diff --output=y',
      'find . -newer README.md',
      // Any name may be a path, after `--` or not.
      'cat -- -p',
      'head -- -n',
      'cat 5',
      'cat -- --',
      'grep -e -- -fx',
      // What the shell would expand.
      'cat a*/secret',
      'cat awa?/secret',
      'ls [a]way',
      'ls -lF',
      'ls -lp',
      'ls -l --color=always',
      'cat ~/x',
      'cat $HOME',
      // Quoting and escapes beyond one whole word.
      'cat "a b"',
      'c\\at README.md',
      // More than one command.
      'cat README.md; cat README.md',
      'cat README.md\ncat README.md',
      "git diff ':/x'",
    ]) {
      expect(plain(command, odd), command).toBe(false);
    }
  });

  it('knows where a path leads before it calls it inside', () => {
    fs.symlinkSync(path.join(outside, 'not-there'), path.join(folder, 'broken'));
    // Longer than a name may be, so the disk refuses to look it up.
    fs.symlinkSync('d'.repeat(300), path.join(folder, 'long'));
    fs.symlinkSync('loop', path.join(folder, 'loop'));
    for (const name of ['broken', 'long', 'loop']) {
      expect(plain(`cat ${name}`), name).toBe(false);
      expect(reads('Read', { file_path: name }), name).toBe(false);
    }
    expect(plain('cat not-yet')).toBe(true);
  });

  it('reads a repo from its top', () => {
    const agent = path.join(folder, 'mono', 'ana');
    fs.mkdirSync(agent, { recursive: true });
    const run = (command: string, root: string) =>
      isPlainReadCommand(command, { cwd: agent, shellCwd: agent, roots: [root] });
    expect(run('git status', agent)).toBe(true);
    const repo = path.join(folder, 'mono', '.git');
    fs.mkdirSync(path.join(repo, 'objects'), { recursive: true });
    fs.mkdirSync(path.join(repo, 'refs'));
    fs.writeFileSync(path.join(repo, 'HEAD'), 'ref: refs/heads/main\n');
    for (const command of ['git show HEAD:a.txt', 'git diff', 'git log -p', 'git status -s']) {
      expect(run(command, agent), command).toBe(false);
      expect(run(command, path.join(folder, 'mono')), command).toBe(true);
    }
    expect(run('ls', agent)).toBe(true);
    // A `.git` that makes no repo of its own here.
    const own = path.join(agent, '.git');
    fs.mkdirSync(own);
    fs.writeFileSync(path.join(own, 'HEAD'), 'ref: refs/heads/main\n');
    expect(run('git status', agent)).toBe(false);
    fs.mkdirSync(path.join(own, 'objects'));
    fs.mkdirSync(path.join(own, 'refs'));
    expect(run('git status', agent)).toBe(true);
    fs.writeFileSync(path.join(own, 'commondir'), '../../.git\n');
    expect(run('git status', agent)).toBe(false);
    fs.rmSync(path.join(own, 'commondir'));
    for (const part of ['objects', 'refs']) {
      fs.rmdirSync(path.join(own, part));
      fs.symlinkSync(path.join(repo, part), path.join(own, part));
      expect(run('git status', agent), part).toBe(false);
      fs.rmSync(path.join(own, part));
      fs.mkdirSync(path.join(own, part));
    }
    expect(run('git status', agent)).toBe(true);
    fs.writeFileSync(path.join(own, 'HEAD'), '');
    expect(run('git status', agent)).toBe(false);
    fs.rmSync(own, { recursive: true });
    fs.symlinkSync('../.git', own);
    expect(run('git status', agent)).toBe(false);
    fs.rmSync(own);
    fs.writeFileSync(own, 'gitdir: ../.git\n');
    expect(run('git status', agent)).toBe(false);
    // A linked worktree's `.git` is a file, and its folder in the repo names it back.
    const linked = path.join(repo, 'worktrees', 'ana');
    fs.mkdirSync(linked, { recursive: true });
    fs.writeFileSync(own, `gitdir: ${linked}\n`);
    expect(run('git status', agent)).toBe(false);
    fs.writeFileSync(path.join(linked, 'gitdir'), `${path.join(folder, 'elsewhere', '.git')}\n`);
    expect(run('git status', agent)).toBe(false);
    fs.writeFileSync(path.join(linked, 'gitdir'), `${own}\n`);
    expect(run('git status', agent)).toBe(true);
    // A folder with its own HEAD, inside a repo that clears.
    const store = path.join(agent, 'store');
    fs.mkdirSync(path.join(store, 'refs'), { recursive: true });
    const from = (shellCwd: string) =>
      isPlainReadCommand('git status', { cwd: agent, shellCwd, roots: [agent] });
    expect(from(store)).toBe(true);
    fs.writeFileSync(path.join(store, 'HEAD'), 'ref: refs/heads/main');
    expect(from(store)).toBe(false);
    expect(from(path.join(store, 'refs'))).toBe(false);
    expect(from(agent)).toBe(true);
  });

  describe('a repo named by a `.git` file', () => {
    let top: string;
    let far: string;
    const status = (roots: string[]) =>
      isPlainReadCommand('git status', { cwd: top, shellCwd: top, roots });
    /** A folder git takes for a repo's own. */
    const gitFolder = (at: string) => {
      fs.mkdirSync(path.join(at, 'objects'), { recursive: true });
      fs.mkdirSync(path.join(at, 'refs'));
      fs.writeFileSync(path.join(at, 'HEAD'), 'ref: refs/heads/main\n');
      return at;
    };

    beforeEach(() => {
      const made = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'held-pointer-')));
      top = path.join(made, 'agent');
      far = path.join(made, 'far');
      fs.mkdirSync(top);
      fs.mkdirSync(path.join(far, 'deep'), { recursive: true });
    });
    afterEach(() => fs.rmSync(path.dirname(top), { recursive: true, force: true }));

    it('is found as the disk finds it, a link before the `..` after it', () => {
      // Read as text this is `agent/repo`, a clean repo. The disk, and git, go to `far/repo`.
      gitFolder(path.join(top, 'repo'));
      gitFolder(path.join(far, 'repo'));
      fs.symlinkSync(path.join(far, 'deep'), path.join(top, 'link'));
      fs.writeFileSync(path.join(top, '.git'), 'gitdir: link/../repo\n');
      expect(status([top])).toBe(false);
      expect(status([top, far])).toBe(true);
    });

    it('names this folder back as the disk reads it', () => {
      const linked = gitFolder(path.join(far, 'repo', 'worktrees', 'ana'));
      fs.writeFileSync(path.join(top, '.git'), `gitdir: ${linked}\n`);
      fs.writeFileSync(path.join(linked, 'gitdir'), `${path.join(top, '.git')}\n`);
      expect(status([top])).toBe(true);
      // Read as text this is the agent's own folder. The disk goes beside `far/deep`.
      fs.symlinkSync(path.join(far, 'deep'), path.join(path.dirname(top), 'link'));
      fs.writeFileSync(path.join(linked, 'gitdir'), `${path.dirname(top)}/link/../agent/.git\n`);
      expect(status([top])).toBe(false);
    });

    it.skipIf(process.platform === 'win32')('is not read from a pipe', () => {
      const linked = gitFolder(path.join(far, 'repo', 'worktrees', 'ana'));
      fs.writeFileSync(path.join(top, '.git'), `gitdir: ${linked}\n`);
      const pipe = path.join(linked, 'gitdir');
      execFileSync('mkfifo', [pipe]);
      // Something answers every read of the pipe, so a check that did read it would clear, not
      // wait for ever.
      const again = 'while echo "$1" > "$2"; do sleep 0.1; done';
      const answer = spawn('sh', ['-c', again, 'sh', path.join(top, '.git'), pipe]);
      try {
        expect(status([top])).toBe(false);
      } finally {
        answer.kill();
      }
    });

    it('clears in a worktree git itself made', () => {
      const repo = path.join(far, 'repo');
      const git = (...args: string[]) =>
        execFileSync('git', ['-c', 'user.name=Ana', '-c', 'user.email=ana@example.com', ...args]);
      git('init', '-q', repo);
      git('-C', repo, 'commit', '-q', '--allow-empty', '--no-gpg-sign', '-m', 'first');
      fs.rmdirSync(top);
      git('-C', repo, 'worktree', 'add', '-q', top);
      expect(status([top])).toBe(true);
    });

    // Only Linux lets a name hold bytes that are not UTF-8.
    it.skipIf(process.platform !== 'linux')('is read only by names it can read exactly', () => {
      const odd = Buffer.concat([Buffer.from(`${top}/repo-`), Buffer.from([0xff])]);
      fs.mkdirSync(odd);
      // A decoy under the name those bytes read as.
      gitFolder(path.join(top, 'repo-\uFFFD'));
      const pointer = path.join(top, '.git');
      fs.writeFileSync(pointer, Buffer.concat([Buffer.from('gitdir: '), odd]));
      expect(status([top])).toBe(false);
      fs.symlinkSync(odd, path.join(top, 'plain'));
      fs.writeFileSync(pointer, 'gitdir: plain\n');
      expect(status([top])).toBe(false);
    });
  });

  it('reads a git format by its own list', () => {
    for (const format of ['%h', '%h-%an', 'oneline', 'format:%h']) {
      expect(plain(`git log --format=${format}`), format).toBe(true);
      expect(plain(`git log --pretty=${format}`), format).toBe(true);
    }
    for (const format of ['%GS', '%GK', '%h%GS', '%+GS', '%-GS', 'format:%GS']) {
      expect(plain(`git log --format=${format}`), format).toBe(false);
      expect(plain(`git log --pretty=${format}`), format).toBe(false);
    }
    expect(plain('git log "--format=%G?"')).toBe(false);
    expect(plain('git show "--pretty=%G?"')).toBe(false);
  });

  it('reads paths from where the shell stands too', () => {
    const src = path.join(folder, 'src');
    expect(plain('cat only/secret')).toBe(true);
    expect(plain('cat only/secret', src)).toBe(false);
    expect(plain('cat not-yet.ts', src)).toBe(true);
    // A command that names no path reads the folder it stands in.
    expect(plain('ls', src)).toBe(true);
    expect(plain('ls', outside)).toBe(false);
    const grep = (shellCwd: string) =>
      fileReadStaysInside('Grep', { pattern: 'x' }, { cwd: folder, shellCwd, roots: [folder] });
    expect(grep(src)).toBe(true);
    expect(grep(outside)).toBe(false);
  });

  it('is not one for a command that writes', () => {
    for (const command of [
      'tree -o .claude/settings.local.json',
      'file -C -m x',
      'tree',
      'file x',
    ]) {
      expect(plain(command), command).toBe(false);
    }
  });
});
