/**
 * Where the audited git runner finds a repository's git folders: real git, real folders.
 * The runner reads `.git` and `commondir` as git does, so the settings it audits are the ones
 * git would use.
 */
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  GitRepoConfigUnsafeError,
  findGitPlaces,
  runSafeGit,
  type BrokenGitPointer,
} from '../safe-git.js';
import { git, marker, plantFilter, repo, scratch, useScratch } from './safe-git.fixtures.js';

describe('runSafeGit', () => {
  useScratch();

  it('reads a .git file exactly as git does, odd spacing included', async () => {
    const main = repo('spacing');
    for (const [name, pointer] of [
      ['trailing', (dir: string) => `gitdir: ${dir} \n`],
      ['leading', (dir: string) => `gitdir:  ${dir}\n`],
    ] as const) {
      const real = path.join(scratch, `${name}-gitdir`);
      const target = name === 'trailing' ? `${real} ` : real;
      fs.rmSync(target, { recursive: true, force: true });
      fs.cpSync(path.join(main, '.git'), target, { recursive: true });
      // A clean decoy where loose parsing would look, so only git's exact reading refuses.
      if (target !== real) {
        fs.rmSync(real, { recursive: true, force: true });
        fs.cpSync(path.join(main, '.git'), real, { recursive: true });
      }
      const filter = path.join(scratch, 'filter.sh');
      fs.writeFileSync(filter, `#!/bin/sh\ntouch '${marker}'\ncat\n`, { mode: 0o755 });
      git(scratch, `--git-dir=${target}`, 'config', 'filter.mark.clean', filter);
      const tree = path.join(scratch, `${name}-tree`);
      fs.rmSync(tree, { recursive: true, force: true });
      fs.cpSync(main, tree, { recursive: true, filter: (src) => !src.endsWith(`${path.sep}.git`) });
      fs.writeFileSync(path.join(tree, '.git'), pointer(real));
      await expect(runSafeGit(['status'], tree)).rejects.toBeInstanceOf(GitRepoConfigUnsafeError);
      expect(fs.existsSync(marker)).toBe(false);
    }
  });

  it('finds the shared folder of every kind of git folder', async () => {
    const other = repo('other');
    plantFilter(other);
    const dir = repo('sharing');
    const dotGit = path.join(dir, '.git');
    const status = (cwd: string) => runSafeGit(['status', '--porcelain=v1'], cwd);
    await expect(status(dir)).resolves.toContain(' M a.txt');
    for (const named of ['../../other/.git', path.join(other, '.git')]) {
      fs.writeFileSync(path.join(dotGit, 'commondir'), `${named}\n`);
      await expect(status(dir), named).rejects.toMatchObject({ keys: ['filter.mark.clean'] });
    }
    // One that leads nowhere, or can't be read.
    fs.writeFileSync(path.join(dotGit, 'commondir'), '../not-there\n');
    await expect(status(dir)).rejects.toMatchObject({ keys: [] });
    fs.rmSync(path.join(dotGit, 'commondir'));
    fs.mkdirSync(path.join(dotGit, 'commondir'));
    await expect(status(dir)).rejects.toMatchObject({ keys: [] });
    // A folder that is a git folder itself, with only a HEAD of its own.
    const bare = path.join(scratch, 'only-head');
    fs.mkdirSync(bare);
    fs.writeFileSync(path.join(bare, 'HEAD'), 'ref: refs/heads/main\n');
    fs.writeFileSync(path.join(bare, 'commondir'), '../other/.git\n');
    await expect(status(bare)).rejects.toMatchObject({ keys: ['filter.mark.clean'] });
    expect(fs.existsSync(marker)).toBe(false);
  });

  it('finds a git folder named through a link, as the disk does', async () => {
    const other = repo('other');
    plantFilter(other);
    const dir = repo('linked');
    const dotGit = path.join(dir, '.git');
    const status = () => runSafeGit(['status', '--porcelain=v1'], dir);
    // Read as plain text, `far/../other/.git` is a folder beside `far`; on disk it is beside `far-away`.
    fs.mkdirSync(path.join(scratch, 'far-away'));
    const lay = (base: string) => {
      fs.symlinkSync(path.join(scratch, 'far-away'), path.join(base, 'far'));
      fs.mkdirSync(path.join(base, 'other'), { recursive: true });
      fs.cpSync(
        path.join(repo(`plain-${path.basename(base)}`), '.git'),
        path.join(base, 'other', '.git'),
        {
          recursive: true,
        }
      );
    };
    lay(dotGit);
    fs.writeFileSync(path.join(dotGit, 'commondir'), 'far/../other/.git\n');
    await expect(status()).rejects.toMatchObject({ keys: ['filter.mark.clean'] });
    fs.rmSync(dotGit, { recursive: true });
    lay(dir);
    fs.writeFileSync(dotGit, 'gitdir: far/../other/.git\n');
    await expect(status()).rejects.toMatchObject({ keys: ['filter.mark.clean'] });
    expect(fs.existsSync(marker)).toBe(false);
  });

  it('finds the folder git finds through a link', async () => {
    const other = repo('other');
    plantFilter(other);
    const dir = repo('chained');
    // The first folder's real place is where the second path starts from.
    const store = path.join(scratch, 'store');
    fs.mkdirSync(store);
    fs.writeFileSync(path.join(store, 'HEAD'), 'ref: refs/heads/main\n');
    fs.writeFileSync(path.join(store, 'commondir'), '../other/.git\n');
    fs.mkdirSync(path.join(dir, 'other'));
    fs.renameSync(path.join(dir, '.git'), path.join(dir, 'other', '.git'));
    fs.symlinkSync(store, path.join(dir, 'inner'));
    fs.writeFileSync(path.join(dir, '.git'), 'gitdir: inner\n');
    await expect(runSafeGit(['status', '--porcelain=v1'], dir)).rejects.toMatchObject({
      keys: ['filter.mark.clean'],
    });
    expect(fs.existsSync(marker)).toBe(false);
  });

  it.runIf(process.platform === 'linux')('reads only names it can read exactly', async () => {
    const dir = repo('exact');
    plantFilter(dir);
    const status = () => runSafeGit(['status', '--porcelain=v1'], dir);
    const odd = Buffer.concat([Buffer.from(path.join(dir, 'x')), Buffer.from([0xff])]);
    fs.renameSync(path.join(dir, '.git'), odd);
    // What the odd name reads as, when it isn't read exactly.
    fs.cpSync(path.join(repo('clean'), '.git'), path.join(dir, 'x\uFFFD'), { recursive: true });
    fs.symlinkSync(odd, path.join(dir, 'plain'));
    fs.writeFileSync(path.join(dir, '.git'), 'gitdir: plain\n');
    await expect(status()).rejects.toMatchObject({ keys: [] });
    fs.unlinkSync(path.join(dir, '.git'));
    git(dir, 'init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(dir, '.git', 'commondir'), '../plain\n');
    await expect(status()).rejects.toMatchObject({ keys: [] });
    expect(fs.existsSync(marker)).toBe(false);
    // Named plainly again, so the clean-up can remove it.
    fs.renameSync(odd, path.join(dir, 'x'));
  });

  it.skipIf(process.platform === 'win32')('reads only regular pointer files', async () => {
    const dir = repo('piped');
    const status = () => runSafeGit(['status', '--porcelain=v1'], dir);
    execFileSync('mkfifo', [path.join(dir, '.git', 'commondir')]);
    await expect(status()).rejects.toMatchObject({ keys: [] });
    fs.rmSync(path.join(dir, '.git'), { recursive: true });
    execFileSync('mkfifo', [path.join(dir, '.git')]);
    await expect(status()).rejects.toMatchObject({ keys: [] });
  });

  it('says what is not there when a git folder can’t be reached', async () => {
    const missing = (named: string | Buffer) => {
      const dir = path.join(scratch, 'pointer');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        path.join(dir, '.git'),
        Buffer.concat([Buffer.from('gitdir: '), Buffer.from(named)])
      );
      const brokenPointers: BrokenGitPointer[] = [];
      expect(findGitPlaces(dir, { brokenPointers })?.gitDirs).toEqual([]);
      return brokenPointers[0]?.missing;
    };
    const real = fs.realpathSync(scratch);
    fs.symlinkSync(path.join(scratch, 'gone', 'deep'), path.join(scratch, 'loose'));
    expect(missing('../none/here')).toBe(path.join(real, 'none', 'here'));
    expect(missing('../none/../here')).toBe(path.join(real, 'none'));
    expect(missing('../loose/x')).toBe(path.join(real, 'gone', 'deep', 'x'));
    for (const named of [Buffer.from([0x61, 0xff]), '../other/.git\0x']) {
      expect(() => missing(named)).toThrow();
      await expect(runSafeGit(['status'], path.join(scratch, 'pointer'))).rejects.toMatchObject({
        keys: [],
      });
    }
  });
});
