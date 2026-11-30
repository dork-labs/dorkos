/**
 * The back-merge side of the Git Data API: `commitFilesViaGitData` writes only
 * `release-backmerge/vX.Y.Z`, runs the caller's tree check before any write,
 * and refuses paths that leave the repo; its CLI adds the repo and branch pins.
 * GitHub is a fake.
 */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BACKMERGE_NEEDS, main, readChangesDir } from '../git-data-commit.ts';
import { commitFilesViaGitData, type FilesCommit, type GhCaller } from '../git-data.ts';

const BASE = '1'.repeat(40);
const BASE_TREE = '2'.repeat(40);
const TREE = '3'.repeat(40);
const COMMIT = '4'.repeat(40);
const ENV = { GH_TOKEN: 'ghs_made_up_token_for_tests_only', GITHUB_REPOSITORY: 'dork-labs/dorkos' };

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

describe('git-data-commit CLI', () => {
  let scratch: string;
  let out: string[];
  beforeEach(() => {
    scratch = mkdtempSync(path.join(tmpdir(), 'git-data-commit-'));
    mkdirSync(path.join(scratch, 'changes/bin'), { recursive: true });
    writeFileSync(path.join(scratch, 'changes/CHANGELOG.md'), 'new\n');
    writeFileSync(path.join(scratch, 'changes/bin/run'), '#!/bin/sh\n');
    writeFileSync(path.join(scratch, 'message'), COMMIT_INPUT.message);
    writeFileSync(path.join(scratch, 'deletes'), 'changelog/unreleased/a.md\n\n');
    out = [];
    vi.spyOn(console, 'log').mockImplementation((m: unknown) => void out.push(String(m)));
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(scratch, { recursive: true, force: true });
  });

  const argv = (branch = 'release-backmerge/v0.144.1') => [
    '--base',
    BASE,
    '--branch',
    branch,
    '--message-file',
    path.join(scratch, 'message'),
    '--changes-dir',
    path.join(scratch, 'changes'),
    '--delete-list',
    path.join(scratch, 'deletes'),
  ];

  it('commits the changes dir and the delete list, printing only the commit', async () => {
    const { gh } = fakeGh();
    await expect(main(argv(), { env: ENV, caller: () => gh })).resolves.toBe(0);
    expect(out).toEqual([COMMIT]);
  });

  it('refuses a release-commit branch, another repo, or a missing input with exit 2', async () => {
    const caller = vi.fn();
    await expect(main(argv('release-commit/v0.144.1'), { env: ENV, caller })).resolves.toBe(2);
    await expect(
      main(argv(), { env: { ...ENV, GITHUB_REPOSITORY: 'someone/dorkos' }, caller })
    ).resolves.toBe(2);
    await expect(main(['--base', BASE], { env: ENV, caller })).resolves.toBe(2);
    expect(caller).not.toHaveBeenCalled();
    expect(BACKMERGE_NEEDS).toMatch(/--changes-dir/);
  });

  it('refuses a symlink in the changes dir', () => {
    symlinkSync(path.join(scratch, 'message'), path.join(scratch, 'changes/linked'));
    expect(() => readChangesDir(path.join(scratch, 'changes'))).toThrow(/is a symlink/);
  });
});
