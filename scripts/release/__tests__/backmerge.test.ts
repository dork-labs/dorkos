/**
 * The back-merge commit: create-only on release-backmerge/v<semver>, the tree
 * checked before any write and after it, reuse only of an identical branch on
 * main, the CLI's exits and output, and the adapter that loads the release
 * lead's Git Data library. The library is a fake (backmerge-fixtures.ts).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { prepareBackmerge, type PreparedBackmerge } from '../backmerge-pick.ts';
import {
  BACKMERGE_BRANCH,
  commitBackmergeViaGitData,
  loadGitDataPort,
  main,
} from '../backmerge.ts';
import { BackmergeRepo, fakePort, NEW_COMMIT, REPO, V } from './backmerge-fixtures.ts';

let repo: BackmergeRepo;
beforeEach(() => {
  repo = new BackmergeRepo();
});
afterEach(() => repo.cleanup());

describe('commitBackmergeViaGitData', () => {
  let prepared: PreparedBackmerge;
  beforeEach(() => {
    repo.build();
    prepared = prepareBackmerge({ dir: repo.dir, version: V, base: repo.B, release: repo.R });
  });
  const commit = (p: PreparedBackmerge, port: ReturnType<typeof fakePort>['port'], r = REPO) =>
    commitBackmergeViaGitData(p, port, r, repo.dir);

  it('commits the prepared files on B, onto the back-merge branch, checking the tree first', async () => {
    const { port, calls, commits } = fakePort(repo);
    expect(await commit(prepared, port)).toEqual({ action: 'COMMIT', commit: NEW_COMMIT });
    expect(calls).toEqual([
      { method: 'GET', path: `/repos/${REPO}/git/matching-refs/heads/release-backmerge/v${V}` },
    ]);
    expect(commits).toEqual([
      {
        repo: REPO,
        parent: repo.B,
        branch: `release-backmerge/v${V}`,
        message: prepared.message,
        writes: prepared.writes,
        deletes: prepared.deletes,
      },
    ]);
  });

  it("stops before any write when GitHub's tree for B is not the checkout's", async () => {
    const blobs = repo.treeOf(repo.B);
    blobs.set('VERSION', { sha: '9'.repeat(40), mode: '100644' });
    await expect(commit(prepared, fakePort(repo, { blobs }).port)).rejects.toThrow(
      /not the checkout's/
    );
  });

  it('refuses when GitHub built another tree', async () => {
    await expect(
      commit(prepared, fakePort(repo, { resultTree: 'e'.repeat(40) }).port)
    ).rejects.toThrow(/is not the one computed here/);
  });

  it('reuses an existing branch only with the same tree on a parent on main', async () => {
    const existing = (parent: string, tree: string) => ({ sha: 'f'.repeat(40), parent, tree });
    const same = fakePort(repo, { existing: existing(repo.P, prepared.tree) });
    expect(await commit(prepared, same.port)).toEqual({ action: 'REUSE', commit: 'f'.repeat(40) });
    expect(same.commitFiles).not.toHaveBeenCalled();
    const otherTree = fakePort(repo, { existing: existing(repo.B, 'e'.repeat(40)) });
    await expect(commit(prepared, otherTree.port)).rejects.toThrow(
      /already exists .* is not this back-merge/
    );
    expect(otherTree.commitFiles).not.toHaveBeenCalled();
    const offMain = fakePort(repo, { existing: existing(repo.R, prepared.tree) });
    await expect(commit(prepared, offMain.port)).rejects.toThrow(/is not this back-merge/);
  });

  it("writes no branch but release-backmerge/v<semver>, by its own rule and the library's", async () => {
    for (const branch of [
      `release-commit/v${V}`,
      `release-backmerge/v${V}/x`,
      'release-backmerge/v01.2.3',
      `release-backmerge/v${V}\n`,
    ]) {
      const { port, calls } = fakePort(repo);
      await expect(commit({ ...prepared, branch }, port)).rejects.toThrow(
        /is not release-backmerge/
      );
      expect(calls).toEqual([]);
    }
    const { port, calls } = fakePort(repo, { branchPattern: /^never$/ });
    await expect(commit(prepared, port)).rejects.toThrow(/is not release-backmerge/);
    expect(calls).toEqual([]);
  });

  it('refuses a repository that is not owner/name', async () => {
    const { port, calls } = fakePort(repo);
    for (const r of ['../..', 'a/..', 'dork-labs', 'a/b/c'])
      await expect(commit(prepared, port, r)).rejects.toThrow(/owner\/name/);
    expect(calls).toEqual([]);
  });

  it('BACKMERGE_BRANCH takes only release-backmerge/v<semver>', () => {
    expect(BACKMERGE_BRANCH.test('release-backmerge/v1.2.3')).toBe(true);
    for (const bad of [
      'release-backmerge/v1.2.3/x',
      'release-backmerge/v1.2.3\n',
      'release-commit/v1.2.3',
      'release-backmerge/v01.2.3',
    ])
      expect(BACKMERGE_BRANCH.test(bad), bad).toBe(false);
  });
});

describe('the CLI', () => {
  const SECRET = 'ghs_sentinel_token_value';
  const env = { GH_TOKEN: SECRET, GITHUB_REPOSITORY: REPO };
  let out: string[];
  let err: string[];
  beforeEach(() => {
    out = [];
    err = [];
    vi.spyOn(console, 'log').mockImplementation((line: string) => void out.push(line));
    vi.spyOn(console, 'error').mockImplementation((line: string) => void err.push(line));
  });
  afterEach(() => vi.restoreAllMocks());
  const args = (extra: Record<string, string> = {}) =>
    Object.entries({
      version: V,
      repo: repo.dir,
      base: repo.B,
      release: repo.R,
      ...extra,
    }).flatMap(([k, v]) => [`--${k}`, v]);

  it('commits and prints the commit', async () => {
    repo.build();
    expect(await main(args(), env, fakePort(repo).port)).toBe(0);
    expect(out).toEqual([`COMMIT ${NEW_COMMIT}`]);
    expect([...out, ...err].join('\n')).not.toContain(SECRET);
  });

  it('prints the plan alone with --dry-run, and calls nothing', async () => {
    repo.build();
    const { port, calls } = fakePort(repo);
    expect(await main([...args(), '--dry-run'], {}, port)).toBe(0);
    expect(out).toEqual([`PLAN ${repo.git('write-tree')}`]);
    expect(calls).toEqual([]);
  });

  it('exits 1 on a refusal and 2 on bad arguments, naming no token', async () => {
    repo.build({ releaseMessage: 'chore: bump' });
    const { port, commitFiles } = fakePort(repo);
    expect(await main(args(), env, port)).toBe(1);
    expect(commitFiles).not.toHaveBeenCalled();
    expect(await main(args({ version: 'v1' }), env, port)).toBe(2);
    expect(await main(args({ base: 'abc' }), env, port)).toBe(2);
    expect(await main(args(), { GITHUB_REPOSITORY: REPO }, port)).toBe(2);
    expect(await main(['--bogus'], env, port)).toBe(2);
    expect([...out, ...err].join('\n')).not.toContain(SECRET);
  });
});

describe('loadGitDataPort (the adapter)', () => {
  const lib =
    (extra: Record<string, unknown> = {}) =>
    async (url: string) =>
      url.endsWith('/git-data.ts')
        ? {
            commitFilesViaGitData: async () => ({}),
            BACKMERGE_BRANCH: /^release-backmerge\/v1$/,
            EXPECTED_REPO: REPO,
            ...extra,
          }
        : { ghFetchCaller: () => async () => ({}) };

  it('refuses while the library is not there', async () => {
    await expect(loadGitDataPort('t', REPO, async () => ({}))).rejects.toThrow(/not on main yet/);
    await expect(
      loadGitDataPort('t', REPO, lib({ commitFilesViaGitData: undefined }))
    ).rejects.toThrow(/not on main yet/);
  });
  it('holds the library to its own repository and branch rule', async () => {
    await expect(loadGitDataPort('t', 'someone/else', lib())).rejects.toThrow(
      /must be dork-labs\/dorkos/
    );
    const port = await loadGitDataPort('t', REPO, lib());
    expect(port.branchPattern?.source).toBe('^release-backmerge\\/v1$');
  });
});
