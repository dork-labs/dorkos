/**
 * Commit a release plan through GitHub's Git Data API, so GitHub signs the
 * commit and no checkout of the release point ever runs a git hook or a tool
 * (design §3). `release-commit.ts --commit` calls {@link commitViaGitData} for
 * the release commit; the back-merge calls {@link commitFilesViaGitData}.
 *
 * The caller is injected, so tests drive it with a fake and nothing here
 * reaches the network on its own. Every answer is checked before it is used,
 * and the branch ref is created, never moved: a branch that already exists is
 * an error, not something to overwrite.
 *
 * The plan was built from a checkout, which can lag P. So before writing
 * anything, P's own tree is read through the same caller and every planned
 * file's `before` must hash to P's blob for that path (an added file must be
 * absent), every file the plan only read must too, and P's fragments must be
 * exactly the ones the plan compiled.
 *
 * @module scripts/release/git-data
 */
import { createHash } from 'node:crypto';
import { ReleaseCommitError } from './errors.ts';
import { assertSelfCheck, releaseSubject, type ReleasePlan } from './plan.ts';

/** One GitHub REST call: method, path (`/repos/...`) and an optional JSON body. */
export type GhCaller = (
  method: 'GET' | 'POST',
  path: string,
  body?: Record<string, unknown>
) => Promise<unknown>;

/** The one repository the release tools write to. */
export const EXPECTED_REPO = 'dork-labs/dorkos';

/** Where the release commit goes. */
export interface GitDataTarget {
  /** `owner/name`. */
  repo: string;
  /** The release point P, a full SHA; the commit's only parent. */
  parent: string;
  /** The branch to create; defaults to `release-commit/v<version>`, and must be exactly that. */
  branch?: string;
}

/** What was created. */
export interface GitDataResult {
  /** The new commit's SHA. */
  commit: string;
  /** Its tree's SHA. */
  tree: string;
  /** The ref created for it, `refs/heads/...`. */
  ref: string;
}

/** One file in the parent's tree. */
export interface TreeBlob {
  /** Its blob SHA. */
  sha: string;
  /** Its git mode, `100644` or `100755`. */
  mode: string;
}

/** A file to write, whole. */
interface FileWrite {
  /** Repo-relative path. */
  path: string;
  /** Its full new contents, UTF-8. */
  contents: string;
}

/** A commit of whole files on top of one parent, onto a new branch. */
export interface FilesCommit {
  /** `owner/name`. */
  repo: string;
  /** The commit's only parent, a full SHA. */
  parent: string;
  /** The branch to create: `release-backmerge/v<semver>`. */
  branch: string;
  /** The commit message. */
  message: string;
  /** Files to add or replace. */
  writes: readonly FileWrite[];
  /** Paths to delete; each must exist in the parent. */
  deletes: readonly string[];
}

const SHA = /^[a-f0-9]{40}$/;
// Each part starts with a letter, digit, `_` or `-`, so a name made only of dots never passes.
const REPO = /^[A-Za-z0-9_-][A-Za-z0-9_.-]*\/[A-Za-z0-9_-][A-Za-z0-9_.-]*$/;
const SEMVER = '(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)';
/** The only branch {@link commitFilesViaGitData} creates. */
export const BACKMERGE_BRANCH = new RegExp(`^release-backmerge/v${SEMVER}$`);
const RELEASE_COMMIT_BRANCH = new RegExp(`^release-commit/v${SEMVER}$`);

/**
 * Commit whole files on top of `parent` and create `branch` for it. Reads the
 * parent and its full tree, hands the tree to `checkTree` (which throws to stop
 * before anything is written), then creates the blobs, a tree on the parent's,
 * a commit with no author (so GitHub signs it as the App) and the branch ref.
 * The ref is created, never moved: a branch that already exists is an error.
 * It creates only `release-backmerge/vX.Y.Z`; the release commit goes through
 * {@link commitViaGitData} and its plan checks.
 */
export async function commitFilesViaGitData(
  gh: GhCaller,
  commit: FilesCommit,
  checkTree?: (blobs: ReadonlyMap<string, TreeBlob>) => void
): Promise<GitDataResult> {
  return writeFiles(gh, commit, BACKMERGE_BRANCH, checkTree);
}

async function writeFiles(
  gh: GhCaller,
  commit: FilesCommit,
  branchRule: RegExp,
  checkTree?: (blobs: ReadonlyMap<string, TreeBlob>) => void
): Promise<GitDataResult> {
  if (!REPO.test(commit.repo))
    throw new ReleaseCommitError(`Not an owner/name repo: ${commit.repo}`);
  if (!SHA.test(commit.parent))
    throw new ReleaseCommitError('The parent must be a full 40-character SHA.');
  if (!branchRule.test(commit.branch))
    throw new ReleaseCommitError(
      `Refused to create ${commit.branch}: not a branch this call writes.`
    );
  if (!commit.message.trim()) throw new ReleaseCommitError('The commit message is empty.');
  const paths = [...commit.writes.map((write) => write.path), ...commit.deletes];
  for (const path of paths) assertRepoPath(path);
  if (new Set(paths).size !== paths.length)
    throw new ReleaseCommitError('A path is written or deleted more than once.');
  const base = `/repos/${commit.repo}/git`;

  const parent = await gh('GET', `${base}/commits/${commit.parent}`);
  if (!isRecord(parent) || parent.sha !== commit.parent || !isRecord(parent.tree))
    throw new ReleaseCommitError(`GitHub did not return the commit ${commit.parent}.`);
  const baseTree = sha(parent.tree.sha, 'the parent tree');
  const blobs = await readTree(gh, `${base}/trees/${baseTree}?recursive=1`, baseTree);
  checkTree?.(blobs);

  const entries: Record<string, unknown>[] = [];
  for (const write of commit.writes) {
    const blob = await gh('POST', `${base}/blobs`, {
      content: Buffer.from(write.contents, 'utf8').toString('base64'),
      encoding: 'base64',
    });
    entries.push({
      path: write.path,
      // A replaced file keeps its mode (an executable stays one); an added one is plain.
      mode: blobs.get(write.path)?.mode ?? '100644',
      type: 'blob',
      sha: sha(isRecord(blob) ? blob.sha : undefined, `the blob for ${write.path}`),
    });
  }
  for (const path of commit.deletes) {
    const inParent = blobs.get(path);
    if (!inParent) throw new ReleaseCommitError(`${path} is not there to delete.`);
    entries.push({ path, mode: inParent.mode, type: 'blob', sha: null });
  }

  const tree = await gh('POST', `${base}/trees`, { base_tree: baseTree, tree: entries });
  const treeSha = sha(isRecord(tree) ? tree.sha : undefined, 'the new tree');
  const made = await gh('POST', `${base}/commits`, {
    message: commit.message,
    tree: treeSha,
    parents: [commit.parent],
  });
  const commitSha = sha(isRecord(made) ? made.sha : undefined, 'the new commit');
  if (!isRecord(made) || !isRecord(made.tree) || made.tree.sha !== treeSha)
    throw new ReleaseCommitError(`GitHub's commit ${commitSha} does not hold the tree ${treeSha}.`);
  const ref = `refs/heads/${commit.branch}`;
  const created = await gh('POST', `/repos/${commit.repo}/git/refs`, { ref, sha: commitSha });
  if (
    !isRecord(created) ||
    created.ref !== ref ||
    !isRecord(created.object) ||
    created.object.sha !== commitSha
  )
    throw new ReleaseCommitError(`GitHub did not create ${ref} at ${commitSha}.`);
  return { commit: commitSha, tree: treeSha, ref };
}

/**
 * Commit a release plan onto `release-commit/v<version>`: the plan's own
 * self-check, then P's tree must match the plan, then
 * {@link commitFilesViaGitData} with the release subject.
 */
export async function commitViaGitData(
  plan: Pick<ReleasePlan, 'version' | 'changes' | 'fragments' | 'inputs'>,
  gh: GhCaller,
  target: GitDataTarget
): Promise<GitDataResult> {
  if (!REPO.test(target.repo))
    throw new ReleaseCommitError(`Not an owner/name repo: ${target.repo}`);
  if (!SHA.test(target.parent))
    throw new ReleaseCommitError('The parent must be a full 40-character SHA.');
  // The same rule as the dry run, again, in case the plan was edited in between.
  assertSelfCheck(plan);
  const branch = `release-commit/v${plan.version}`;
  if (target.branch !== undefined && target.branch !== branch)
    throw new ReleaseCommitError(`The release commit goes on ${branch}, not ${target.branch}.`);
  const writes: FileWrite[] = [];
  const deletes: string[] = [];
  for (const change of plan.changes) {
    if (change.status === 'D') {
      deletes.push(change.path);
      continue;
    }
    if (change.after === undefined)
      throw new ReleaseCommitError(`${change.path} is ${change.status} but has no contents.`);
    writes.push({ path: change.path, contents: change.after });
  }
  return writeFiles(
    gh,
    {
      repo: target.repo,
      parent: target.parent,
      branch,
      message: `${releaseSubject(plan.version)}\n`,
      writes,
      deletes,
    },
    RELEASE_COMMIT_BRANCH,
    (blobs) => assertPlanMatchesTree(plan, blobs, target.parent)
  );
}

/** A plain repo-relative path: no `..`, no leading `/`, no backslash, nothing under `.git`. */
function assertRepoPath(path: string): void {
  const parts = path.split('/');
  if (
    !path ||
    path.includes('\\') ||
    path.includes('\0') ||
    parts.some((part) => part === '' || part === '.' || part === '..' || part === '.git')
  )
    throw new ReleaseCommitError(`Not a plain repo path: ${JSON.stringify(path)}`);
}

/**
 * Git's blob id for `text`: sha1 over `blob <byte length>\0` and the bytes.
 *
 * @internal Exported for testing.
 */
export function gitBlobSha(text: string): string {
  const bytes = Buffer.from(text, 'utf8');
  return createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
}

async function readTree(
  gh: GhCaller,
  path: string,
  treeSha: string
): Promise<Map<string, TreeBlob>> {
  const tree = await gh('GET', path);
  if (!isRecord(tree) || tree.sha !== treeSha || !Array.isArray(tree.tree))
    throw new ReleaseCommitError(`GitHub did not return the tree ${treeSha}.`);
  // A truncated listing could hide a fragment or a file the plan changes.
  if (tree.truncated !== false)
    throw new ReleaseCommitError(`GitHub returned only part of the tree ${treeSha}.`);
  const blobs = new Map<string, TreeBlob>();
  for (const entry of tree.tree)
    if (
      isRecord(entry) &&
      entry.type === 'blob' &&
      typeof entry.path === 'string' &&
      typeof entry.mode === 'string'
    )
      blobs.set(entry.path, { sha: sha(entry.sha, entry.path), mode: entry.mode });
  return blobs;
}

function assertPlanMatchesTree(
  plan: Pick<ReleasePlan, 'changes' | 'fragments' | 'inputs'>,
  blobs: ReadonlyMap<string, TreeBlob>,
  parent: string
): void {
  const lagging = (why: string) =>
    new ReleaseCommitError(
      `The plan was not built from ${parent.slice(0, 12)}: ${why}. Plan again from that commit.`
    );
  for (const change of plan.changes) {
    const inP = blobs.get(change.path);
    if (change.status === 'A') {
      if (inP) throw lagging(`${change.path} already exists there`);
      continue;
    }
    if (!inP) throw lagging(`${change.path} is not there`);
    if (change.before === undefined || gitBlobSha(change.before) !== inP.sha)
      throw lagging(`${change.path} differs there`);
  }
  // A file the plan only read (the migrations table, which can raise the
  // version) must be P's too, or the version was decided from another tree.
  for (const input of plan.inputs) {
    const inP = blobs.get(input.path);
    if (!inP || gitBlobSha(input.before) !== inP.sha) throw lagging(`${input.path} differs there`);
  }
  const fragments = [...blobs.keys()]
    .filter((path) => /^changelog\/unreleased\/[^/]+\.md$/.test(path))
    .map((path) => path.slice('changelog/unreleased/'.length))
    .sort();
  if (fragments.join('\n') !== [...plan.fragments].sort().join('\n'))
    throw lagging(
      `its fragments are ${fragments.join(', ') || 'none'}, not the ${plan.fragments.length} the plan compiled`
    );
}

function sha(value: unknown, what: string): string {
  if (typeof value !== 'string' || !SHA.test(value))
    throw new ReleaseCommitError(`GitHub did not return a SHA for ${what}.`);
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
