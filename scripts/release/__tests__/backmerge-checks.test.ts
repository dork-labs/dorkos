/**
 * The back-merge's pure content checks: the path subset, deletions, release
 * files judged by main's rule, the notes stamp, plain paths and modes, and
 * GitHub's tree against the checkout.
 */
import { describe, expect, it } from 'vitest';
import {
  AGENT_NOTES_FILE,
  checkBackmergeChanges,
  onlyStampedNotes,
  pathProblem,
  treeMatchesCheckout,
  type PathChange,
} from '../backmerge-checks.ts';
import { CHANGELOG_P, CHANGELOG_R, notes, V } from './backmerge-fixtures.ts';

describe('checkBackmergeChanges', () => {
  const change = (p: string, status: PathChange['status'], mode = '100644'): PathChange => ({
    path: p,
    status,
    baseMode: status === 'A' ? '000000' : mode,
    mode: status === 'D' ? '000000' : mode,
    baseSha: '1'.repeat(40),
    sha: '2'.repeat(40),
  });
  const release = [
    change('VERSION', 'M'),
    change('CHANGELOG.md', 'M'),
    change('changelog/unreleased/a.md', 'D'),
  ];
  const base = (p: string) =>
    ({
      VERSION: '0.141.0\n',
      'CHANGELOG.md': CHANGELOG_P,
      [AGENT_NOTES_FILE]: notes(['Shipped', 'next'], ['Kept', 'next']),
    })[p];
  const after = (p: string) =>
    ({
      VERSION: `${V}\n`,
      'CHANGELOG.md': CHANGELOG_R,
      [AGENT_NOTES_FILE]: notes(['Shipped', V], ['Kept', 'next']),
    })[p];
  const ok = [...release, change(AGENT_NOTES_FILE, 'M')];
  const run = (changes: PathChange[], afterFn = after) =>
    checkBackmergeChanges({ version: V, release, changes, base, after: afterFn });

  it('passes the release files and the stamped notes', () => {
    expect(run(ok)).toEqual([]);
  });
  it('refuses a stray path', () => {
    expect(run([...ok, change('src/x.ts', 'M')])).toEqual([
      'src/x.ts is not a file the release commit changed',
    ]);
  });
  it('refuses a deletion outside the release commit', () => {
    expect(run([...ok, change('changelog/unreleased/z.md', 'D')])).toContain(
      'changelog/unreleased/z.md is not a file the release commit changed'
    );
    expect(run([change('VERSION', 'D'), change('CHANGELOG.md', 'M')]).join('\n')).toMatch(
      /VERSION is deleted, but the release commit did not delete it/
    );
  });
  it('refuses a notes change beyond the version literal', () => {
    const edited = (p: string) =>
      p === AGENT_NOTES_FILE
        ? notes(['Shipped', V], ['Kept', 'next']).replace('do a thing.', 'do more.')
        : after(p);
    expect(run(ok, edited)).toEqual([`${AGENT_NOTES_FILE} changes more than 'next' to '${V}'`]);
    const other = (p: string) =>
      p === AGENT_NOTES_FILE ? notes(['Shipped', '9.9.9'], ['Kept', 'next']) : after(p);
    expect(run(ok, other)).toHaveLength(1);
  });
  it("judges release files against B with main's rule", () => {
    const wrong = (p: string) => (p === 'VERSION' ? '0.143.0\n' : after(p));
    expect(run(ok, wrong).join('\n')).toMatch(/non-release-file\] .*VERSION/);
  });
  it('refuses symlinks, submodules, mode and type changes, and unplain paths', () => {
    expect(run([...ok, { ...change('VERSION', 'M'), mode: '120000' }]).join('\n')).toMatch(
      /symlink or a submodule/
    );
    expect(run([{ ...change('VERSION', 'M'), mode: '100755' }, ...ok.slice(1)]).join('\n')).toMatch(
      /changes mode/
    );
    expect(run([...ok, { ...change('CHANGELOG.md', 'T') }]).join('\n')).toMatch(/changes type/);
    expect(run([...ok, change('../x', 'M')])).toContain('../x has an empty, . or .. segment');
    expect(run([])).toEqual(['the back-merge changes nothing']);
  });
});

describe('the small checks', () => {
  it('pathProblem refuses anything but a plain relative path', () => {
    expect(pathProblem('a/b.md')).toBeUndefined();
    for (const bad of [
      '',
      '/etc/passwd',
      'a/../b',
      './a',
      'a//b',
      '.git/config',
      'x/.GIT/y',
      'a\\b',
    ])
      expect(pathProblem(bad), bad).toBeDefined();
  });
  it('onlyStampedNotes allows next to the version and nothing else', () => {
    const was = notes(['A', 'next'], ['B', '0.1.0']);
    expect(onlyStampedNotes(was, notes(['A', V], ['B', '0.1.0']), V)).toBe(true);
    expect(onlyStampedNotes(was, was, V)).toBe(true);
    expect(onlyStampedNotes(was, notes(['A', V], ['B', V]), V)).toBe(false);
    expect(onlyStampedNotes(was, notes(['B', '0.1.0'], ['A', V]), V)).toBe(false);
    expect(onlyStampedNotes(was, `${notes(['A', V], ['B', '0.1.0'])}// extra\n`, V)).toBe(false);
    expect(onlyStampedNotes(was, 'not notes', V)).toBe(false);
  });
  it("treeMatchesCheckout refuses a tree that is not the checkout's", () => {
    const changes: PathChange[] = [
      {
        path: 'VERSION',
        status: 'M',
        baseMode: '100644',
        mode: '100644',
        baseSha: '1'.repeat(40),
        sha: '2'.repeat(40),
      },
      {
        path: 'new.md',
        status: 'A',
        baseMode: '000000',
        mode: '100644',
        baseSha: '0'.repeat(40),
        sha: '3'.repeat(40),
      },
    ];
    const check = treeMatchesCheckout(changes);
    const blob = (sha: string, mode = '100644') => ({ sha: sha.repeat(40), mode });
    expect(() => check(new Map([['VERSION', blob('1')]]))).not.toThrow();
    expect(() => check(new Map([['VERSION', blob('9')]]))).toThrow(/not the checkout's/);
    expect(() => check(new Map([['VERSION', blob('1', '120000')]]))).toThrow(
      /symlink or submodule/
    );
    expect(() => check(new Map())).toThrow(/not the checkout's/);
    expect(() =>
      check(
        new Map([
          ['VERSION', blob('1')],
          ['new.md', blob('3')],
        ])
      )
    ).toThrow(/already exists/);
  });
});
