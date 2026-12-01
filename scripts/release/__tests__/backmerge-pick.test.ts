/**
 * The back-merge's local half on a throwaway git repository: R checked by
 * main's release rule, picked onto B with hardened git, the notes stamped, and
 * every refusal (a conflict, R not a release commit, a symlink, a binary file,
 * a checkout that is not B or not clean).
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AGENT_NOTES_FILE } from '../backmerge-checks.ts';
import { HARDENED_GIT_ARGS, prepareBackmerge } from '../backmerge-pick.ts';
import { BackmergeRepo, notes, V } from './backmerge-fixtures.ts';

let repo: BackmergeRepo;
beforeEach(() => {
  repo = new BackmergeRepo();
});
afterEach(() => repo.cleanup());

const prepare = (base = repo.B) =>
  prepareBackmerge({ dir: repo.dir, version: V, base, release: repo.R });

describe('prepareBackmerge on a fixture repository', () => {
  it('picks R onto B, stamps the shipped note, and writes only release files and the notes', () => {
    repo.build();
    const prepared = prepare();
    expect(prepared.branch).toBe(`release-backmerge/v${V}`);
    expect(prepared.stamped).toEqual(['Shipped']);
    expect(prepared.deletes.sort()).toEqual([
      'changelog/unreleased/a.md',
      'changelog/unreleased/b.md',
    ]);
    expect(prepared.writes.map((w) => w.path).sort()).toEqual(
      [
        'CHANGELOG.md',
        'VERSION',
        AGENT_NOTES_FILE,
        'package.json',
        'packages/cli/package.json',
      ].sort()
    );
    const written = new Map(prepared.writes.map((w) => [w.path, w.contents]));
    expect(written.get('VERSION')).toBe(`${V}\n`);
    expect(written.get(AGENT_NOTES_FILE)).toBe(
      notes(['Old', '0.133.0'], ['Shipped', V], ['After the cut', 'next'])
    );
    // Main's own work stays: the fragment added after the cut, and src/x.ts.
    expect(prepared.changes.map((c) => c.path)).not.toContain('changelog/unreleased/c.md');
    expect(prepared.changes.map((c) => c.path)).not.toContain('src/x.ts');
    expect(prepared.tree).toBe(repo.git('write-tree'));
    expect(prepared.message).toBe(
      `chore(release): back-merge v${V}\n\nThe release commit ${repo.R} of v${V}, picked onto main, with the agent release notes it shipped stamped ${V}.\n`
    );
  });

  it('leaves the notes alone when nothing was next at the release point (stamp exit 3)', () => {
    repo.build({ noteAtP: '0.140.0' });
    const prepared = prepare();
    expect(prepared.stamped).toEqual([]);
    expect(prepared.changes.map((c) => c.path)).not.toContain(AGENT_NOTES_FILE);
  });

  it('runs no git hook in the checkout', () => {
    repo.build();
    const marker = path.join(repo.root, 'hook-ran');
    repo.write('.git/hooks/post-commit', `#!/bin/sh\ntouch '${marker}'\n`);
    execFileSync('chmod', ['+x', path.join(repo.dir, '.git/hooks/post-commit')]);
    prepare();
    expect(existsSync(marker)).toBe(false);
    expect(HARDENED_GIT_ARGS).toEqual(
      expect.arrayContaining([
        'core.hooksPath=/dev/null',
        'submodule.recurse=false',
        'filter.lfs.process=',
        'core.fsmonitor=',
      ])
    );
  });

  it('refuses a conflict, and leaves the checkout at B', () => {
    repo.build({
      mainEdit: () =>
        repo.write(
          'CHANGELOG.md',
          '# Changelog\n\n## [0.141.1] - by hand\n\n- A hotfix\n\n## [0.141.0] - 2026-11-23\n\n- Older\n'
        ),
    });
    expect(() => prepare()).toThrow(/does not apply cleanly to main .* \(a conflict\)/);
    expect(repo.git('rev-parse', 'HEAD')).toBe(repo.B);
  });

  it('refuses an R whose subject is not the release subject', () => {
    repo.build({ releaseMessage: 'chore: bump' });
    expect(() => prepare()).toThrow(
      /is not the release commit for v0\.142\.0:\n.*release-commit-subject/
    );
  });

  it('refuses an R that changes a file that is not release metadata', () => {
    repo.build({ releaseEdit: () => repo.write('src/evil.ts', 'x\n') });
    expect(() => prepare()).toThrow(/non-release-file/);
  });

  it('refuses an R that names a cherry-picked source', () => {
    repo.build({
      releaseMessage: `chore(release): v${V}\n\n(cherry picked from commit ${'e'.repeat(40)})`,
    });
    expect(() => prepare()).toThrow(/source-not-on-main/);
  });

  it('refuses an R that adds a release file as a symlink', () => {
    // The release blog path: main's rule alone would let an added file there through.
    repo.build({
      releaseEdit: () => {
        mkdirSync(path.join(repo.dir, 'blog'), { recursive: true });
        symlinkSync('../VERSION', path.join(repo.dir, `blog/dorkos-${V.replaceAll('.', '-')}.mdx`));
      },
    });
    expect(() => prepare()).toThrow(/as a symlink, submodule or type change/);
  });

  it('refuses a file it could not write as text', () => {
    repo.build({
      releaseEdit: () =>
        repo.write(
          `apps/site/public/product/archive/v${V}/hero.png`,
          Buffer.from([0x89, 0x50, 0xff, 0xfe, 0x00])
        ),
    });
    expect(() => prepare()).toThrow(/is not UTF-8 text/);
  });

  it('refuses a written file whose bytes differ from what git staged', () => {
    // A .gitattributes on main: the pick writes VERSION with CRLF to the
    // checkout, while the index (and so the tree) holds it with LF.
    repo.build({ mainEdit: () => repo.write('.gitattributes', 'VERSION text eol=crlf\n') });
    expect(() => prepare()).toThrow(/\n {2}VERSION differs from what git staged/);
  });

  it('refuses a checkout that is not at B, or not clean', () => {
    repo.build();
    expect(() => prepare(repo.P)).toThrow(/not at main's tip/);
    repo.write('stray.txt', 'x');
    expect(() => prepare()).toThrow(/not clean/);
  });
});
