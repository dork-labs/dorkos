/**
 * The folder walk (spec `publish-and-share` §5.2, §5.3): every entry under a
 * source folder, in name order, through the checks of §5.2. The walk never
 * follows a link, file or folder, so it never leaves the folder's real path.
 * A hidden or tool folder (`.git`, `node_modules`) is left out whole and not
 * walked into.
 *
 * @module services/publishing-copy/walk-folder
 */
import { promises as fs, type BigIntStats } from 'node:fs';
import {
  NOT_FOUND,
  absoluteOf,
  copyEntry,
  leaveOut,
  limitFailure,
  newCopyState,
  realRoot,
  type CopyState,
  type LimitFailure,
} from './copy-state.js';
import { finishCopy } from './finish-copy.js';
import { isHiddenOrToolFolder } from './name-rules.js';
import type { PublishCopyFailure, PublishCopyLimits, PublishCopyList } from './types.js';

/**
 * The most entries one walk looks at, kept and left out together. A folder
 * bigger than this could not be published, and walking all of it would only
 * spend time.
 */
const MAX_WALK_ENTRIES = 10_000;

/** A walk in progress: the copy, and how many entries it has looked at. */
interface Walk {
  state: CopyState;
  seen: number;
}

/**
 * Look at one entry: walk into a folder, leave a hidden or tool folder out
 * whole, and run every other entry through the file checks.
 *
 * @param walk - The walk.
 * @param rel - The entry's page-relative path.
 * @param name - The entry's own name.
 */
async function visit(walk: Walk, rel: string, name: string): Promise<LimitFailure | null> {
  let stat: BigIntStats;
  try {
    stat = await fs.lstat(absoluteOf(walk.state, rel), { bigint: true });
  } catch {
    leaveOut(walk.state, rel, 'not_regular_file');
    return null;
  }
  if (!stat.isDirectory()) return copyEntry(walk.state, rel, stat);
  if (isHiddenOrToolFolder(name)) {
    leaveOut(walk.state, rel, 'hidden_or_tool');
    return null;
  }
  return walkInto(walk, rel);
}

/**
 * Walk one folder's entries in name order. A folder that cannot be listed is
 * left out as protected.
 *
 * @param walk - The walk.
 * @param rel - The folder's page-relative path; `''` is the source folder itself.
 */
async function walkInto(walk: Walk, rel: string): Promise<LimitFailure | null> {
  let names: string[];
  try {
    names = await fs.readdir(rel === '' ? walk.state.root : absoluteOf(walk.state, rel));
  } catch (err) {
    if (rel === '') throw err;
    leaveOut(walk.state, rel, 'protected');
    return null;
  }
  for (const name of names.sort()) {
    walk.seen += 1;
    if (walk.seen > MAX_WALK_ENTRIES) {
      return limitFailure('version_files', walk.state.limits.versionFiles);
    }
    const failure = await visit(walk, rel === '' ? name : `${rel}/${name}`, name);
    if (failure) return failure;
  }
  return null;
}

/**
 * Walk a source folder and answer the list a copy would be made from: every
 * file to copy, with its bytes and hash, every file left out and why, the
 * warnings, and the list's digest. Writes nothing.
 *
 * `web_files` needs `index.html` at the folder's top (`not_publishable`,
 * `no_index_file`); `doc` reads markdown as the doc's source and needs no
 * entry file. A folder that is missing, a link, or not a folder answers
 * `not_found`, the same as one outside its root.
 *
 * @param opts - The source folder, the data folder, the limits, and the kind of page.
 */
export async function walkFolderForPublish(opts: {
  root: string;
  dorkHome: string;
  limits: PublishCopyLimits;
  kind: 'web_files' | 'doc';
}): Promise<PublishCopyList | PublishCopyFailure> {
  const root = await realRoot(opts.root);
  if (root === null) return NOT_FOUND;
  const walk: Walk = { state: newCopyState(root, opts, opts.kind === 'doc'), seen: 0 };
  let failure: LimitFailure | null;
  try {
    failure = await walkInto(walk, '');
  } catch {
    return NOT_FOUND;
  }
  if (failure) return failure;
  const web = opts.kind === 'web_files';
  return finishCopy(walk.state, { requireIndex: web, warnOutsideLoads: web });
}
