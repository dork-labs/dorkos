/**
 * The back-merge side of the Git Data API: `commitFilesViaGitData` writes only
 * `release-backmerge/vX.Y.Z`, runs the caller's tree check before any write,
 * and refuses paths that leave the repo. GitHub is a fake.
 */
import { describe, expect, it } from 'vitest';
import { commitFilesViaGitData, type FilesCommit, type GhCaller } from '../git-data.ts';

const BASE = '1'.repeat(40);
const BASE_TREE = '2'.repeat(40);
const TREE = '3'.repeat(40);
const COMMIT = '4'.repeat(40);

function fakeGh(): { gh: GhCaller; calls: { method: string; path: string; body?: unknown }[] } {
  const calls: { method: string; path: string; body?: unknown }[] = [];
  let blobs = 0;
  const gh: GhCaller = async (method, p, body) => {
    calls.push({ method, path: p, ...(body ? { body } : {}) });
    if (p.endsWith(`/git/commits/${BASE}`)) return { sha: BASE, tree: { sha: BASE_TREE } };
    if (p.endsWith(`/git/trees/${BASE_TREE}?recursive=1`))
      return {
        sha: BASE_TREE,
        truncated: false,
        tree: [
          { path: 'CHANGELOG.md', mode: '100644', type: 'blob', sha: '5'.repeat(40) },
          { path: 'bin/run', mode: '100755', type: 'blob', sha: '6'.repeat(40) },
          { path: 'changelog/unreleased/a.md', mode: '100644', type: 'blob', sha: '7'.repeat(40) },
        ],
      };
    if (p.endsWith('/git/blobs')) return { sha: (++blobs).toString(16).padStart(40, 'a') };
    if (p.endsWith('/git/trees')) return { sha: TREE };
    if (p.endsWith('/git/commits')) return { sha: COMMIT, tree: { sha: TREE } };
    if (p.endsWith('/git/refs')) return { ref: body?.ref, object: { sha: body?.sha } };
    throw new Error(`unexpected ${method} ${p}`);
  };
  return { gh, calls };
}

const COMMIT_INPUT: FilesCommit = {
  repo: 'dork-labs/dorkos',
  parent: BASE,
  branch: 'release-backmerge/v0.144.1',
  message: 'chore(release): back-merge v0.144.1\n',
  writes: [
    { path: 'CHANGELOG.md', contents: 'new\n' },
    { path: 'bin/run', contents: '#!/bin/sh\n' },
  ],
  deletes: ['changelog/unreleased/a.md'],
};

describe('commitFilesViaGitData', () => {
  it('writes and deletes on top of the base, keeps modes, and creates the back-merge branch', async () => {
    const { gh, calls } = fakeGh();
    await expect(commitFilesViaGitData(gh, COMMIT_INPUT)).resolves.toEqual({
      commit: COMMIT,
      tree: TREE,
      ref: 'refs/heads/release-backmerge/v0.144.1',
    });
    const tree = calls.find((call) => call.path.endsWith('/git/trees'))?.body as {
      tree: { path: string; mode: string; sha: string | null }[];
    };
    expect(tree.tree.map((entry) => [entry.path, entry.mode, entry.sha === null])).toEqual([
      ['CHANGELOG.md', '100644', false],
      ['bin/run', '100755', false],
      ['changelog/unreleased/a.md', '100644', true],
    ]);
    const commit = calls.find((call) => call.path.endsWith('/git/commits'))?.body;
    expect(commit).toEqual({ message: COMMIT_INPUT.message, tree: TREE, parents: [BASE] });
  });

  it('refuses a release-commit branch, or any other, before any call', async () => {
    for (const branch of [
      'release-commit/v0.144.1',
      'main',
      'release-backmerge/v0.144',
      'x/release-backmerge/v1.2.3',
      'release-backmerge/v1.2.3/x',
      'release-backmerge/v1.2.3\n',
      'release-backmerge/v01.2.3',
    ]) {
      const { gh, calls } = fakeGh();
      await expect(commitFilesViaGitData(gh, { ...COMMIT_INPUT, branch })).rejects.toThrow(
        /Refused to create/
      );
      expect(calls).toEqual([]);
    }
  });

  it('refuses a repo made of dots, and paths that leave the repo', async () => {
    const { gh, calls } = fakeGh();
    await expect(commitFilesViaGitData(gh, { ...COMMIT_INPUT, repo: '../..' })).rejects.toThrow(
      /owner\/name/
    );
    for (const bad of ['../x', '/etc/x', 'a\\b', '.git/config', 'a//b', ''])
      await expect(
        commitFilesViaGitData(gh, { ...COMMIT_INPUT, writes: [{ path: bad, contents: 'x' }] })
      ).rejects.toThrow(/Not a plain repo path/);
    expect(calls).toEqual([]);
  });

  it("runs the caller's tree check before writing anything", async () => {
    const { gh, calls } = fakeGh();
    await expect(
      commitFilesViaGitData(gh, COMMIT_INPUT, () => {
        throw new Error('content check failed');
      })
    ).rejects.toThrow(/content check failed/);
    expect(calls.map((call) => call.method)).toEqual(['GET', 'GET']);
  });

  it('refuses to delete a path the base does not have', async () => {
    const { gh } = fakeGh();
    await expect(
      commitFilesViaGitData(gh, { ...COMMIT_INPUT, deletes: ['nope.md'] })
    ).rejects.toThrow(/not there to delete/);
  });
});
