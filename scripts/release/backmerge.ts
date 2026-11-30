/**
 * Back-merge a published release to main (DOR-5574, design §4): the release
 * commit R, picked onto main's tip B, plus the agent release notes stamped with
 * the version, committed through GitHub's Git Data API onto
 * `release-backmerge/vX.Y.Z`. `scripts/daily-release.sh backmerge` runs it in
 * the daily release's BACKMERGE step, then opens the pull request to main.
 *
 *   node scripts/release/backmerge.ts --version X.Y.Z --repo <checkout of B> \
 *     --base <B> --release <R> [--dry-run]
 *
 * GH_TOKEN and GITHUB_REPOSITORY come from the env. Prints one line on stdout:
 * `COMMIT <sha>` (created), `REUSE <sha>` (the branch already held exactly this
 * back-merge) or, with --dry-run, `PLAN <tree>` after the planned files.
 *
 * WHAT IT CHECKS, before any write:
 *
 *   - the checkout is B, clean, and R is a release commit by main's own
 *     release-branch rule (`checkReleaseCherryPicks`, the rule the
 *     release-branch-contents check and the publish run): subject
 *     `chore(release): vX.Y.Z`, one parent, only release files;
 *   - `git cherry-pick -x R` applies with no conflict, and the stamp (main's
 *     `stampReleaseNotes`) reads both notes files;
 *   - every changed path is one R changed, or the agent release notes file;
 *     every deletion is one of R's; every release-file change, judged against
 *     B, passes the same rule; the notes file changes only `version: 'next'`
 *     to `'X.Y.Z'`, byte for byte otherwise;
 *   - every written file is a regular file inside the checkout (no symlink),
 *     its path plain (no `..`, no leading `/`, no `.git` segment), its mode
 *     B's (never a symlink or a submodule), and its bytes exactly what the
 *     local index holds;
 *   - GitHub's tree for B, read before the first write, matches the checkout
 *     for every path written (`checkTree`).
 *
 * The branch is created, never moved. One that already exists is reused only
 * when its one parent is on main and its tree is the tree computed here;
 * otherwise this refuses.
 *
 * The pick and the local checks are in `backmerge-pick.ts`, the content
 * checks in `backmerge-checks.ts`; this module commits, or reuses, the branch.
 * Git runs with hooks, fsmonitor, submodule recursion, automatic maintenance
 * and the LFS filters off. Nothing from the checkout is run.
 *
 * Exit 0: done. Exit 1: refused (a conflict, or a check above). Exit 2: bad
 * arguments or a broken tool. The workflow opens one issue on any non-zero.
 *
 * @module scripts/release/backmerge
 */
import { parseArgs } from 'node:util';
import { runIfMain } from '../../packages/cli/scripts/release-branch/entry.ts';
import { treeMatchesCheckout, type TreeBlob } from './backmerge-checks.ts';
import {
  assertInputs,
  gitOk,
  prepareBackmerge,
  UsageError,
  type FileWrite,
  type PreparedBackmerge,
} from './backmerge-pick.ts';
import { ReleaseCommitError } from './errors.ts';

/** The only branch shape this writes: `release-backmerge/v<X.Y.Z>`. */
export const BACKMERGE_BRANCH =
  /^release-backmerge\/v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;

const SHA = /^[0-9a-f]{40}$/;
const REPO = /^[A-Za-z0-9_-][A-Za-z0-9_.-]*\/[A-Za-z0-9_-][A-Za-z0-9_.-]*$/;

export type { FileWrite, PreparedBackmerge, TreeBlob };

// --- The release lead's Git Data library, behind one adapter --------------

/** One GitHub REST call (the release lead's `GhCaller`). */
export type GhCaller = (
  method: 'GET' | 'POST',
  path: string,
  body?: Record<string, unknown>
) => Promise<unknown>;

/** What `commitFilesViaGitData` commits. */
export interface FilesCommit {
  repo: string;
  parent: string;
  branch: string;
  message: string;
  writes: readonly FileWrite[];
  deletes: readonly string[];
}

/** What `commitFilesViaGitData` created. */
export interface GitDataResult {
  commit: string;
  tree: string;
  ref: string;
}

/** `commitFilesViaGitData(gh, commit, checkTree?)`. */
export type CommitFiles = (
  gh: GhCaller,
  commit: FilesCommit,
  checkTree?: (blobs: ReadonlyMap<string, TreeBlob>) => void
) => Promise<GitDataResult>;

/** The GitHub side of a back-merge: a caller and the commit function. */
export interface GitDataPort {
  gh: GhCaller;
  commitFiles: CommitFiles;
  /** The library's own branch rule, checked as well as {@link BACKMERGE_BRANCH}. */
  branchPattern?: RegExp;
}

/** Loads a module by URL; injectable so a test can stand in for the library. */
export type ModuleLoader = (url: string) => Promise<Record<string, unknown>>;

/**
 * THE ADAPTER. The release lead's `commitFilesViaGitData`, `BACKMERGE_BRANCH`
 * and `EXPECTED_REPO` (scripts/release/git-data.ts) and `ghFetchCaller`
 * (scripts/release/gh-fetch.ts, PR #4809) are not on main yet, so they are
 * loaded here, by name, and refused when absent. Once they land, this body
 * becomes static imports:
 *
 *   import { BACKMERGE_BRANCH as LIB_BRANCH, commitFilesViaGitData, EXPECTED_REPO } from './git-data.ts';
 *   import { ghFetchCaller } from './gh-fetch.ts';
 */
export async function loadGitDataPort(
  token: string,
  repo: string,
  load: ModuleLoader = async (url) => (await import(url)) as Record<string, unknown>
): Promise<GitDataPort> {
  const gitData = await load(new URL('./git-data.ts', import.meta.url).href).catch(() => ({}));
  const ghFetch = await load(new URL('./gh-fetch.ts', import.meta.url).href).catch(() => ({}));
  const commitFiles = (gitData as Record<string, unknown>).commitFilesViaGitData;
  const ghFetchCaller = (ghFetch as Record<string, unknown>).ghFetchCaller;
  if (typeof commitFiles !== 'function' || typeof ghFetchCaller !== 'function')
    throw new ReleaseCommitError(
      'commitFilesViaGitData and ghFetchCaller are not on main yet (scripts/release/git-data.ts, gh-fetch.ts), so no back-merge can be committed.'
    );
  const expected = (gitData as Record<string, unknown>).EXPECTED_REPO;
  if (typeof expected === 'string' && repo !== expected)
    throw new UsageError(`GITHUB_REPOSITORY must be ${expected}.`);
  const branchPattern = (gitData as Record<string, unknown>).BACKMERGE_BRANCH;
  return {
    gh: (ghFetchCaller as (options: { token: string; repo: string }) => GhCaller)({ token, repo }),
    commitFiles: commitFiles as CommitFiles,
    ...(branchPattern instanceof RegExp ? { branchPattern } : {}),
  };
}

// --- Commit: create the branch, or reuse an identical one ----------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** What {@link commitBackmergeViaGitData} did. */
export interface BackmergeOutcome {
  action: 'COMMIT' | 'REUSE';
  commit: string;
}

/**
 * Commit a prepared back-merge through the Git Data API, or reuse the branch
 * when it already holds exactly this back-merge on a parent that is on main.
 */
export async function commitBackmergeViaGitData(
  prepared: PreparedBackmerge,
  port: GitDataPort,
  repo: string,
  dir: string
): Promise<BackmergeOutcome> {
  if (!REPO.test(repo) || repo.split('/').some((part) => part === '.' || part === '..'))
    throw new UsageError(`Not an owner/name repository: ${repo}`);
  const { branch } = prepared;
  if (!BACKMERGE_BRANCH.test(branch) || (port.branchPattern && !port.branchPattern.test(branch)))
    throw new ReleaseCommitError(`${branch} is not release-backmerge/v<X.Y.Z>.`);
  const ref = `refs/heads/${branch}`;

  const listed = await port.gh('GET', `/repos/${repo}/git/matching-refs/heads/${branch}`);
  if (!Array.isArray(listed))
    throw new ReleaseCommitError(`GitHub did not list the refs for ${branch}.`);
  const existing = listed.find((entry) => isRecord(entry) && entry.ref === ref);
  if (existing !== undefined) {
    const sha = isRecord(existing) && isRecord(existing.object) ? existing.object.sha : undefined;
    if (typeof sha !== 'string' || !SHA.test(sha))
      throw new ReleaseCommitError(`GitHub did not return a commit for ${ref}.`);
    const commit = await port.gh('GET', `/repos/${repo}/git/commits/${sha}`);
    const parents = isRecord(commit) && Array.isArray(commit.parents) ? commit.parents : [];
    const parent = parents.length === 1 && isRecord(parents[0]) ? parents[0].sha : undefined;
    const tree = isRecord(commit) && isRecord(commit.tree) ? commit.tree.sha : undefined;
    const onMain =
      typeof parent === 'string' &&
      SHA.test(parent) &&
      gitOk(dir, ['merge-base', '--is-ancestor', parent, prepared.base]);
    if (!onMain || tree !== prepared.tree)
      throw new ReleaseCommitError(
        `${branch} already exists at ${sha.slice(0, 12)} and is not this back-merge (its parent is not on main, or its tree differs). It is never moved; delete it or finish it by hand.`
      );
    return { action: 'REUSE', commit: sha };
  }

  const result = await port.commitFiles(
    port.gh,
    {
      repo,
      parent: prepared.base,
      branch,
      message: prepared.message,
      writes: prepared.writes,
      deletes: prepared.deletes,
    },
    treeMatchesCheckout(prepared.changes)
  );
  if (!SHA.test(result.commit) || result.ref !== ref)
    throw new ReleaseCommitError(`GitHub did not create ${ref}.`);
  if (result.tree !== prepared.tree)
    throw new ReleaseCommitError(
      `GitHub's tree ${result.tree.slice(0, 12)} for ${branch} is not the one computed here (${prepared.tree.slice(0, 12)}).`
    );
  return { action: 'COMMIT', commit: result.commit };
}

// --- CLI ------------------------------------------------------------------

/** Run the CLI; resolves to the exit code. `port` is injected by tests. */
export async function main(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
  port?: GitDataPort
): Promise<number> {
  let values: {
    version?: string;
    repo?: string;
    base?: string;
    release?: string;
    'dry-run'?: boolean;
  };
  try {
    ({ values } = parseArgs({
      args: [...argv],
      options: {
        version: { type: 'string' },
        repo: { type: 'string' },
        base: { type: 'string' },
        release: { type: 'string' },
        'dry-run': { type: 'boolean' },
      },
      strict: true,
    }));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 2;
  }
  const { version, repo: dir, base, release } = values;
  if (!version || !dir || !base || !release) {
    console.error('--version, --repo, --base and --release are all required.');
    return 2;
  }
  try {
    assertInputs(version, base, release);
    const repo = env.GITHUB_REPOSITORY ?? '';
    const token = env.GH_TOKEN ?? '';
    if (!values['dry-run'] && (!repo || !token)) {
      console.error('GH_TOKEN and GITHUB_REPOSITORY are required.');
      return 2;
    }
    const prepared = prepareBackmerge({ dir, version, base, release });
    for (const name of prepared.stamped) console.error(`stamped ${version}: ${name}`);
    for (const change of prepared.changes) console.error(`${change.status} ${change.path}`);
    if (values['dry-run']) {
      console.log(`PLAN ${prepared.tree}`);
      return 0;
    }
    const outcome = await commitBackmergeViaGitData(
      prepared,
      port ?? (await loadGitDataPort(token, repo)),
      repo,
      dir
    );
    console.log(`${outcome.action} ${outcome.commit}`);
    return 0;
  } catch (error) {
    // The message only: never a cause or a stack, which could carry a request.
    console.error(error instanceof Error ? error.message : String(error));
    return error instanceof ReleaseCommitError ? 1 : 2;
  }
}

runIfMain(import.meta.url, () => {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 2;
    }
  );
});
