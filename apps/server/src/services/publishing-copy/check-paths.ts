/**
 * The check of a given list of paths (spec `publish-and-share` §5.1, §11.4):
 * the same rules as the folder walk, for files a caller names one by one.
 *
 * Every path is asked first, before anything else, whether it is a plain
 * relative path: an empty path, an absolute one or one starting with a drive
 * letter, a `..` anywhere, an empty or `.` segment, a backslash or a NUL
 * refuses the whole list (`not_publishable`, `path_invalid`).
 *
 * These are the web-file rules. A mini app's build inputs are `.ts` sources,
 * which they would leave out; PS8 adds a build-input mode (spec §11.4). Then no link on the way to a file is followed, so no path
 * can resolve outside the root.
 *
 * @module services/publishing-copy/check-paths
 */
import { promises as fs, type BigIntStats } from 'node:fs';
import {
  NOT_FOUND,
  absoluteOf,
  copyEntry,
  leaveOut,
  newCopyState,
  realRoot,
  type CopyState,
  type LimitFailure,
} from './copy-state.js';
import { finishCopy } from './finish-copy.js';
import type { PublishCopyFailure, PublishCopyLimits, PublishCopyList } from './types.js';

/**
 * Whether a listed path is anything but a plain relative path inside the root.
 *
 * @param rel - A path as the caller listed it.
 */
function isInvalidListedPath(rel: string): boolean {
  return (
    rel.length === 0 ||
    rel.startsWith('/') ||
    /^[A-Za-z]:/.test(rel) ||
    rel.includes('\\') ||
    rel.includes('\0') ||
    rel.includes('..') ||
    rel.split('/').some((part) => part === '' || part === '.')
  );
}

/** What the folders on the way to a listed file came to. */
type Approach = 'clear' | 'link' | 'missing';

/**
 * Look at each folder on the way to a listed file without following any:
 * `link` when one is a link, `missing` when one is not a folder that is there.
 *
 * @param state - The copy.
 * @param rel - The listed path.
 */
async function approach(state: CopyState, rel: string): Promise<Approach> {
  const parts = rel.split('/');
  for (let depth = 1; depth < parts.length; depth += 1) {
    const folder = absoluteOf(state, parts.slice(0, depth).join('/'));
    const stat = await fs.lstat(folder).catch(() => null);
    if (stat === null) return 'missing';
    if (stat.isSymbolicLink()) return 'link';
    if (!stat.isDirectory()) return 'missing';
  }
  return 'clear';
}

/**
 * Check one listed path: a link on the way leaves it out, a missing one ends
 * the check as `not_found`, and a file runs through every file check.
 *
 * @param state - The copy.
 * @param rel - The listed path.
 */
async function checkOne(
  state: CopyState,
  rel: string
): Promise<LimitFailure | typeof NOT_FOUND | null> {
  const way = await approach(state, rel);
  if (way === 'missing') return NOT_FOUND;
  if (way === 'link') {
    leaveOut(state, rel, 'symlink');
    return null;
  }
  let stat: BigIntStats;
  try {
    stat = await fs.lstat(absoluteOf(state, rel), { bigint: true });
  } catch {
    return NOT_FOUND;
  }
  return copyEntry(state, rel, stat);
}

/**
 * Check a given list of paths under a root and answer the list a copy would
 * be made from, by the same rules as `walkFolderForPublish`, with no
 * entry file needed. A missing root, or a listed file that is not there,
 * answers `not_found`. Writes nothing.
 *
 * `kind: 'doc'` reads a listed markdown file as the doc's source, as the walk
 * does for a doc; every other rule is the same. Web files by default.
 *
 * @param opts - The root, the paths relative to it (`/`-separated), the data folder, the limits and the kind of page.
 */
export async function checkPathsForPublish(opts: {
  root: string;
  paths: readonly string[];
  dorkHome: string;
  limits: PublishCopyLimits;
  kind?: 'web_files' | 'doc';
}): Promise<PublishCopyList | PublishCopyFailure> {
  const invalid = opts.paths.find(isInvalidListedPath);
  if (invalid !== undefined) {
    return { ok: false, code: 'not_publishable', reason: 'path_invalid', path: invalid };
  }
  const root = await realRoot(opts.root);
  if (root === null) return NOT_FOUND;
  const state = newCopyState(root, opts, opts.kind === 'doc');
  for (const rel of [...new Set(opts.paths)].sort()) {
    const failure = await checkOne(state, rel);
    if (failure) return failure;
  }
  return finishCopy(state, { requireIndex: false, warnOutsideLoads: false });
}
