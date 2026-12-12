/**
 * The back-merge's local half (DOR-5574): check the release commit R, pick it
 * onto the checkout of main's tip B, stamp the agent release notes, and read
 * back exactly what changed, for the checks in `backmerge-checks.ts`. It writes
 * only to the local checkout; `backmerge.ts` commits the result.
 *
 * Git runs with hooks, fsmonitor, submodule recursion, automatic maintenance
 * and the LFS filters off, and without the GitHub token. Nothing from the
 * checkout is run.
 *
 * @module scripts/release/backmerge-pick
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  checkReleaseCherryPicks,
  type ReleaseBranchFile,
} from '../../packages/cli/scripts/release-branch/rules.ts';
import {
  AGENT_NOTES_FILE,
  BAD_MODES,
  checkBackmergeChanges,
  parseRawDiff,
  pathProblem,
  type PathChange,
} from './backmerge-checks.ts';
import { ReleaseCommitError } from './errors.ts';
import { stampReleaseNotes } from './stamp-release-notes.ts';

const SHA = /^[0-9a-f]{40}$/;
const VERSION = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;

/**
 * Every git call leads with these: no hook, no fsmonitor program, no
 * submodule recursion, no automatic housekeeping, no LFS filter.
 * @internal Exported for testing.
 */
export const HARDENED_GIT_ARGS: readonly string[] = [
  '-c',
  'core.hooksPath=/dev/null',
  '-c',
  'core.fsmonitor=',
  '-c',
  'safe.bareRepository=explicit',
  '-c',
  'submodule.recurse=false',
  '-c',
  'diff.ignoreSubmodules=all',
  '-c',
  'status.submoduleSummary=false',
  '-c',
  'gc.auto=0',
  '-c',
  'maintenance.auto=false',
  '-c',
  'filter.lfs.smudge=',
  '-c',
  'filter.lfs.clean=',
  '-c',
  'filter.lfs.process=',
  '-c',
  'filter.lfs.required=false',
  '-c',
  'commit.gpgsign=false',
];

function gitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_LFS_SKIP_SMUDGE: '1',
    GIT_TERMINAL_PROMPT: '0',
  };
  // Git never needs the token; keep it out of every child.
  delete env.GH_TOKEN;
  delete env.GITHUB_TOKEN;
  return env;
}

/** Run git in `dir` with the hardened flags; its stdout as bytes. */
function git(dir: string, args: readonly string[]): Buffer {
  return execFileSync('git', [...HARDENED_GIT_ARGS, '-C', dir, ...args], {
    env: gitEnv(),
    maxBuffer: 256 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function gitText(dir: string, args: readonly string[]): string {
  return git(dir, args).toString('utf8');
}

/** Whether a hardened git command succeeds. */
export function gitOk(dir: string, args: readonly string[]): boolean {
  try {
    git(dir, args);
    return true;
  } catch {
    return false;
  }
}

/** A blob at `<rev>:<path>` as text, or undefined when there is none. */
function blobText(dir: string, rev: string, file: string): string | undefined {
  try {
    return git(dir, ['cat-file', 'blob', `${rev}:${file}`]).toString('utf8');
  } catch {
    return undefined;
  }
}

/** Git's blob id for these bytes. */
function blobSha(bytes: Buffer): string {
  return createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
}

/** A file to write, as text (the release lead's `FileWrite`). */
export interface FileWrite {
  path: string;
  contents: string;
}

/** A back-merge ready to commit. */
export interface PreparedBackmerge {
  version: string;
  base: string;
  release: string;
  branch: string;
  message: string;
  writes: FileWrite[];
  deletes: string[];
  /** What changes against B (paths, modes, SHAs). */
  changes: PathChange[];
  /** The tree the back-merge commit must have. */
  tree: string;
  /** Notes stamped with the version. */
  stamped: string[];
}

/** The fixed commit message: no text from the notes or the release. */
function backmergeMessage(version: string, release: string): string {
  return `chore(release): back-merge v${version}\n\nThe release commit ${release} of v${version}, picked onto main, with the agent release notes it shipped stamped ${version}.\n`;
}

/** Bad arguments: exit 2. */
export class UsageError extends Error {
  /** Create the error. */
  constructor(message: string) {
    super(message);
    this.name = 'UsageError';
  }
}

/** Throw unless the inputs have their exact shapes. */
export function assertInputs(version: string, base: string, release: string): void {
  if (!VERSION.test(version)) throw new UsageError('--version must be X.Y.Z.');
  if (!SHA.test(base) || !SHA.test(release))
    throw new UsageError('--base and --release must be full 40-character SHAs.');
}

/** Refuse unless R is a release commit for `version` by main's release-branch rule; returns P. */
function checkReleaseCommit(
  dir: string,
  version: string,
  release: string
): {
  p: string;
  releaseChanges: PathChange[];
} {
  const refuse = (why: string) => new ReleaseCommitError(why);
  if (!gitOk(dir, ['cat-file', '-e', `${release}^{commit}`]))
    throw refuse(`The release commit ${release.slice(0, 12)} is not in the checkout.`);
  const parents = gitText(dir, ['rev-list', '--parents', '-n', '1', release]).trim().split(' ');
  if (parents.length !== 2 || parents[0] !== release)
    throw refuse(`${release.slice(0, 12)} does not have exactly one parent.`);
  const p = parents[1]!;
  const releaseChanges = parseRawDiff(
    gitText(dir, ['diff-tree', '-r', '--raw', '-z', '--no-renames', '--no-abbrev', p, release])
  );
  for (const change of releaseChanges)
    if (BAD_MODES.has(change.baseMode) || BAD_MODES.has(change.mode) || change.status === 'T')
      throw refuse(
        `The release commit changes ${change.path} as a symlink, submodule or type change.`
      );
  const releaseFiles: ReleaseBranchFile[] = releaseChanges.map((change) => {
    const before = change.status === 'A' ? undefined : blobText(dir, p, change.path);
    const after = change.status === 'D' ? undefined : blobText(dir, release, change.path);
    return {
      path: change.path,
      status: change.status,
      ...(before === undefined ? {} : { before }),
      ...(after === undefined ? {} : { after }),
    };
  });
  const findings = checkReleaseCherryPicks({
    version,
    commits: [
      {
        sha: release,
        parents: [p],
        message: gitText(dir, ['show', '-s', '--format=%B', release]),
        patchId: undefined,
        files: releaseFiles,
      },
    ],
    // A release commit is no pick: a pick trailer refuses (not on main).
    isMainAncestor: () => false,
    patchIdOf: () => undefined,
    isInBase: () => false,
    isRevertedOnMain: () => false,
  });
  if (findings.length)
    throw refuse(
      `${release.slice(0, 12)} is not the release commit for v${version}:\n` +
        findings.map((f) => `  [${f.code}] ${f.detail.slice(0, 200)}`).join('\n')
    );
  return { p, releaseChanges };
}

/**
 * Read every written file from disk: regular, inside the checkout, and
 * exactly the bytes the index (and so the tree) holds, as UTF-8 text.
 */
function readWrites(
  dir: string,
  changes: readonly PathChange[]
): { bytes: Map<string, Buffer>; problems: string[] } {
  const root = realpathSync(dir);
  const bytes = new Map<string, Buffer>();
  const problems: string[] = [];
  for (const change of changes) {
    if (change.status === 'D' || pathProblem(change.path)) continue;
    const full = path.join(dir, change.path);
    const stat = lstatSync(full, { throwIfNoEntry: false });
    if (!stat?.isFile()) {
      problems.push(`${change.path} is not a regular file (a symlink or missing)`);
      continue;
    }
    const real = realpathSync(full);
    if (!real.startsWith(root + path.sep)) {
      problems.push(`${change.path} resolves outside the checkout`);
      continue;
    }
    const data = readFileSync(full);
    if (blobSha(data) !== change.sha) problems.push(`${change.path} differs from what git staged`);
    else if (!Buffer.from(data.toString('utf8'), 'utf8').equals(data))
      problems.push(`${change.path} is not UTF-8 text, which the Git Data commit writes`);
    else bytes.set(change.path, data);
  }
  return { bytes, problems };
}

/**
 * Check R, pick it onto the checkout at B, stamp the notes, and check what
 * changed. Writes only to the local checkout.
 */
export function prepareBackmerge(input: {
  dir: string;
  version: string;
  base: string;
  release: string;
}): PreparedBackmerge {
  const { dir, version, base, release } = input;
  assertInputs(version, base, release);
  const refuse = (why: string) => new ReleaseCommitError(why);

  if (gitText(dir, ['rev-parse', '--verify', 'HEAD^{commit}']).trim() !== base)
    throw refuse(`The checkout is not at main's tip ${base.slice(0, 12)}.`);
  if (gitText(dir, ['status', '--porcelain=v1', '-z', '--untracked-files=all']) !== '')
    throw refuse('The checkout of main is not clean.');
  const { p, releaseChanges } = checkReleaseCommit(dir, version, release);

  // The pick. A conflict leaves nothing behind and refuses.
  try {
    git(dir, [
      '-c',
      'user.name=daily-release',
      '-c',
      'user.email=daily-release@users.noreply.github.com',
      'cherry-pick',
      '-x',
      release,
    ]);
  } catch {
    gitOk(dir, ['cherry-pick', '--abort']);
    throw refuse(
      `The release commit ${release.slice(0, 12)} does not apply cleanly to main at ${base.slice(0, 12)} (a conflict).`
    );
  }
  if (gitText(dir, ['rev-parse', '--verify', 'HEAD^']).trim() !== base)
    throw refuse('The pick did not land on main at B.');

  // The stamp: notes that were `next` at the release point ship as this version.
  const released = blobText(dir, p, AGENT_NOTES_FILE);
  const notesPath = path.join(dir, AGENT_NOTES_FILE);
  if (released === undefined) throw refuse(`${AGENT_NOTES_FILE} is not at the release point.`);
  const notesStat = lstatSync(notesPath, { throwIfNoEntry: false });
  if (!notesStat?.isFile()) throw refuse(`${AGENT_NOTES_FILE} is not a regular file on main.`);
  const stamp = stampReleaseNotes(released, readFileSync(notesPath, 'utf8'), version);
  if (stamp.stamped.length) writeFileSync(notesPath, stamp.text);

  git(dir, ['add', '-u']);
  if (
    gitText(dir, ['status', '--porcelain=v1', '-z', '--untracked-files=all'])
      .split('\0')
      .some((l) => l.startsWith('??'))
  )
    throw refuse('The pick left files git does not track.');
  const changes = parseRawDiff(
    gitText(dir, [
      'diff-index',
      '--cached',
      '-r',
      '--raw',
      '-z',
      '--no-renames',
      '--no-abbrev',
      base,
    ])
  );
  const tree = gitText(dir, ['write-tree']).trim();

  const { bytes, problems } = readWrites(dir, changes);
  problems.push(
    ...checkBackmergeChanges({
      version,
      release: releaseChanges,
      changes,
      base: (file) => blobText(dir, base, file),
      after: (file) => bytes.get(file)?.toString('utf8'),
    })
  );
  if (problems.length)
    throw refuse(
      `The back-merge of v${version} holds more than the release commit's metadata:\n` +
        problems.map((problem) => `  ${problem.slice(0, 200)}`).join('\n')
    );

  return {
    version,
    base,
    release,
    branch: `release-backmerge/v${version}`,
    message: backmergeMessage(version, release),
    writes: changes
      .filter((change) => change.status !== 'D')
      .map((change) => ({ path: change.path, contents: bytes.get(change.path)!.toString('utf8') })),
    deletes: changes.filter((change) => change.status === 'D').map((change) => change.path),
    changes,
    tree,
    stamped: [...stamp.stamped],
  };
}
