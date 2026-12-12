/**
 * The back-merge's content checks (DOR-5574, Security's condition 4): pure
 * functions over what changed, so each rule is tested on its own. The pick
 * (`backmerge-pick.ts`) feeds them what git reports; `backmerge.ts` hands
 * {@link treeMatchesCheckout} to the Git Data commit as its `checkTree`.
 *
 * @module scripts/release/backmerge-checks
 */
import path from 'node:path';
import {
  checkReleaseCherryPicks,
  type ReleaseBranchFile,
} from '../../packages/cli/scripts/release-branch/rules.ts';
import { ReleaseCommitError } from './errors.ts';
import { readNotes } from './stamp-release-notes.ts';

/** The one file a back-merge may change beyond the release commit's own. */
export const AGENT_NOTES_FILE = 'apps/server/src/services/session/new-since/agent-release-notes.ts';

/** Git modes never written or read through: a symlink and a submodule. */
export const BAD_MODES: ReadonlySet<string> = new Set(['120000', '160000']);

/** A blob in GitHub's tree for the parent: its SHA and mode (the release lead's `TreeBlob`). */
export interface TreeBlob {
  sha: string;
  mode: string;
}

/** One path in a `--raw` diff: its status and both modes and SHAs. */
export interface PathChange {
  path: string;
  status: 'A' | 'M' | 'D' | 'T';
  /** The mode before (`000000` when added). */
  baseMode: string;
  /** The mode after (`000000` when deleted). */
  mode: string;
  /** The blob before (forty zeros when added). */
  baseSha: string;
  /** The blob after (forty zeros when deleted). */
  sha: string;
}

/** Parse `git diff-* --raw -z --no-renames` output. */
export function parseRawDiff(raw: string): PathChange[] {
  const parts = raw.split('\0');
  const changes: PathChange[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const meta = parts[i]!;
    const file = parts[i + 1]!;
    const match = /^:(\d{6}) (\d{6}) ([0-9a-f]{40}) ([0-9a-f]{40}) ([AMDT])$/.exec(meta);
    if (!match) throw new ReleaseCommitError(`Unexpected git diff output: ${meta.slice(0, 80)}`);
    changes.push({
      path: file,
      status: match[5] as PathChange['status'],
      baseMode: match[1]!,
      mode: match[2]!,
      baseSha: match[3]!,
      sha: match[4]!,
    });
  }
  return changes;
}

/** Why a path is not a plain repository path, or undefined when it is. */
export function pathProblem(file: string): string | undefined {
  if (!file || file.includes('\0') || file.includes('\\'))
    return 'is empty or holds NUL or a backslash';
  if (file.startsWith('/')) return 'is absolute';
  const segments = file.split('/');
  if (segments.some((s) => s === '' || s === '.' || s === '..'))
    return 'has an empty, . or .. segment';
  if (segments.some((s) => s.toLowerCase() === '.git')) return 'has a .git segment';
  if (path.posix.normalize(file) !== file) return 'is not normalised';
  return undefined;
}

/**
 * True when `after` is `before` with some `version: 'next'` literals rewritten
 * to `'<version>'`, and nothing else: the same notes, in the same order, byte
 * for byte everywhere else.
 * @internal Exported for testing.
 */
export function onlyStampedNotes(before: string, after: string, version: string): boolean {
  try {
    const was = readNotes(before);
    const now = readNotes(after);
    if (was.length !== now.length) return false;
    let expected = before;
    const stamped = [];
    for (let i = 0; i < was.length; i++) {
      const b = was[i]!;
      const a = now[i]!;
      if (a.name !== b.name) return false;
      if (a.version === b.version) continue;
      if (b.version !== 'next' || a.version !== version) return false;
      stamped.push(b);
    }
    for (const note of stamped.sort((x, y) => y.versionAt - x.versionAt))
      expected = `${expected.slice(0, note.versionAt)}'${version}'${expected.slice(note.versionAt + note.literal.length)}`;
    return expected === after;
  } catch {
    return false;
  }
}

/** What {@link checkBackmergeChanges} judges. */
export interface ContentCheckInput {
  version: string;
  /** What the release commit R changed against its parent P. */
  release: readonly PathChange[];
  /** What the back-merge changes against B. */
  changes: readonly PathChange[];
  /** B's text for a path, or undefined. */
  base: (file: string) => string | undefined;
  /** The back-merge's text for a path, or undefined. */
  after: (file: string) => string | undefined;
}

/**
 * Every reason the back-merge holds more than the release commit's metadata
 * and the stamped notes. An empty list is a pass.
 */
export function checkBackmergeChanges(input: ContentCheckInput): string[] {
  const problems: string[] = [];
  const released = new Map(input.release.map((change) => [change.path, change]));
  const releaseFiles: ReleaseBranchFile[] = [];
  if (!input.changes.length) problems.push('the back-merge changes nothing');
  for (const change of input.changes) {
    const where = `${change.path}`;
    const bad = pathProblem(change.path);
    if (bad) {
      problems.push(`${where} ${bad}`);
      continue;
    }
    if (change.status === 'T') problems.push(`${where} changes type`);
    if (BAD_MODES.has(change.baseMode) || BAD_MODES.has(change.mode))
      problems.push(`${where} is a symlink or a submodule`);
    else if (change.status === 'M' && change.mode !== change.baseMode)
      problems.push(`${where} changes mode`);
    else if (change.status === 'A' && change.mode !== '100644')
      problems.push(`${where} is added with mode ${change.mode}, not 100644`);
    if (change.path === AGENT_NOTES_FILE) {
      const before = input.base(change.path);
      const after = input.after(change.path);
      if (
        change.status !== 'M' ||
        before === undefined ||
        after === undefined ||
        !onlyStampedNotes(before, after, input.version)
      )
        problems.push(`${where} changes more than 'next' to '${input.version}'`);
      continue;
    }
    const inRelease = released.get(change.path);
    if (!inRelease) {
      problems.push(`${where} is not a file the release commit changed`);
      continue;
    }
    if (change.status === 'D' && inRelease.status !== 'D')
      problems.push(`${where} is deleted, but the release commit did not delete it`);
    const before = change.status === 'A' ? undefined : input.base(change.path);
    const after = change.status === 'D' ? undefined : input.after(change.path);
    releaseFiles.push({
      path: change.path,
      status: change.status,
      ...(before === undefined ? {} : { before }),
      ...(after === undefined ? {} : { after }),
    });
  }
  // The release files, judged against B, by main's release-branch rule.
  if (releaseFiles.length) {
    const findings = checkReleaseCherryPicks({
      version: input.version,
      commits: [
        {
          sha: 'f'.repeat(40),
          parents: ['e'.repeat(40)],
          message: `chore(release): v${input.version}\n`,
          patchId: undefined,
          files: releaseFiles,
        },
      ],
      isMainAncestor: () => false,
      patchIdOf: () => undefined,
      isInBase: () => false,
      isRevertedOnMain: () => false,
    });
    for (const finding of findings) problems.push(`[${finding.code}] ${finding.detail}`);
  }
  return problems;
}

/**
 * The `checkTree` hook: GitHub's tree for B must hold, for every path the
 * back-merge touches, exactly the blob and mode the checkout had, and none of
 * them may be a symlink or a submodule.
 */
export function treeMatchesCheckout(
  changes: readonly PathChange[]
): (blobs: ReadonlyMap<string, TreeBlob>) => void {
  return (blobs) => {
    for (const change of changes) {
      const onGitHub = blobs.get(change.path);
      if (onGitHub && BAD_MODES.has(onGitHub.mode))
        throw new ReleaseCommitError(`${change.path} is a symlink or submodule on main.`);
      if (change.status === 'A') {
        if (onGitHub)
          throw new ReleaseCommitError(`${change.path} already exists in GitHub's main tree.`);
        continue;
      }
      if (!onGitHub || onGitHub.sha !== change.baseSha || onGitHub.mode !== change.baseMode)
        throw new ReleaseCommitError(
          `${change.path} in GitHub's tree for main is not the checkout's.`
        );
    }
  };
}
