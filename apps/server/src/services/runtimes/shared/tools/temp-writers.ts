/**
 * Who could have written a path under a temp folder (spec `fewer-asks` §8.2.1). Anyone may make a
 * file or folder in a shared temp folder, so a name there proves nothing about whose words it
 * holds. A path below one reads as ours only when this user owns it and every folder above it up
 * to the temp folder, none of them lets anyone else write, and a file has no second name (a hard
 * link to a file from elsewhere). A folder is judged with everything below it, as a search or a
 * wildcard reads it; a tree too big to look through counts as someone else's, and a link inside
 * it is judged by where it leads. The temp folder itself must be one others cannot swap things
 * in: this user's or the system's, or sticky.
 * A path not there yet is judged by the folder it would be made in, unless a link stands there.
 * Anything else, a failed look-up among them, counts as someone else's.
 *
 * Only permission bits and owners are read; an access list on top of them can only be added by
 * the owner.
 *
 * @module services/runtimes/shared/tools/temp-writers
 */
import { lstatSync, readdirSync, realpathSync, type Stats } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Write bits for the group and everyone else. */
const OTHERS_WRITE = 0o022;

/** How many entries below a folder are looked at before it counts as someone else's. */
const MAX_TREE_ENTRIES = 2000;

let rootsKey: string | undefined;
let rootsCache: string[] = [];

/** The temp folders a path is judged against, as written and as the filesystem resolves them. */
function tempRoots(): string[] {
  // eslint-disable-next-line no-restricted-syntax -- CLAUDE_CODE_TMPDIR is the Claude Code CLI's own variable, mirrored here, not a DorkOS setting env.ts models
  const cliTemp = process.env.CLAUDE_CODE_TMPDIR;
  const key = `${os.tmpdir()}\0${cliTemp ?? ''}`;
  if (key === rootsKey) return rootsCache;
  const roots = [
    os.tmpdir(),
    ...(cliTemp && path.isAbsolute(cliTemp) ? [cliTemp] : []),
    '/tmp',
    '/private/tmp',
    '/var/tmp',
    '/private/var/tmp',
    '/var/folders',
    '/private/var/folders',
  ];
  rootsKey = key;
  rootsCache = [...new Set(roots.flatMap(withResolved))];
  return rootsCache;
}

/** A folder as written and, when it is there, as the filesystem resolves it. */
function withResolved(folder: string): string[] {
  const absolute = path.resolve(folder);
  try {
    return [absolute, realpathSync.native(absolute)];
  } catch {
    return [absolute];
  }
}

/** Whether `target` is strictly inside `folder`. Both absolute. */
function isBelow(target: string, folder: string): boolean {
  const relative = path.relative(folder, target);
  return (
    relative !== '' &&
    relative !== '..' &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

/**
 * The nearest temp folder a path lies strictly below, if any.
 *
 * @param target - An absolute path.
 */
export function tempRootOf(target: string): string | undefined {
  let nearest: string | undefined;
  for (const root of tempRoots()) {
    if (isBelow(target, root) && (nearest === undefined || root.length > nearest.length)) {
      nearest = root;
    }
  }
  return nearest;
}

/** Whether one entry, looked at without following a link, is this user's alone. */
function entryIsOwn(stat: Stats, uid: number): boolean {
  if (stat.uid !== uid || (stat.mode & OTHERS_WRITE) !== 0) return false;
  if (stat.isFile()) return stat.nlink === 1;
  return stat.isDirectory();
}

/**
 * Whether only this user could have written a path that is already resolved: the path and each
 * folder above it, up to but not including `stopAt`, belong to this user and let no one else
 * write; a file also has a single name.
 *
 * @param real - The path, resolved (no links left in it).
 * @param stopAt - A resolved folder above it, which is not checked.
 */
export function onlyThisUserWrote(real: string, stopAt: string): boolean {
  const uid = process.getuid?.();
  if (uid === undefined || !isBelow(real, stopAt)) return false;
  if (!entryIsOwn(lstatSync(real), uid)) return false;
  for (let folder = path.dirname(real); folder !== stopAt; folder = path.dirname(folder)) {
    const stat = lstatSync(folder);
    if (!stat.isDirectory() || !entryIsOwn(stat, uid)) return false;
  }
  return true;
}

/**
 * Whether everything below a resolved folder is this user's alone, within the entry cap. A link
 * is judged by where it leads, since a wildcard reads through it: that place must be under a temp
 * folder and this user's alone too, and a folder it leads to is looked through the same way.
 */
function treeIsOwn(folder: string, uid: number): boolean {
  const queue = [folder];
  const visited = new Set(queue);
  let seen = 0;
  for (let next = 0; next < queue.length; next += 1) {
    const current = queue[next]!;
    for (const name of readdirSync(current)) {
      seen += 1;
      if (seen > MAX_TREE_ENTRIES) return false;
      let entry = path.join(current, name);
      let stat = lstatSync(entry);
      if (stat.isSymbolicLink()) {
        entry = realpathSync.native(entry);
        const root = tempRootOf(entry);
        if (root === undefined || !onlyThisUserWrote(entry, root)) return false;
        if (!rootHoldsStill(root, uid)) return false;
        stat = lstatSync(entry);
      } else if (!entryIsOwn(stat, uid)) {
        return false;
      }
      if (stat.isDirectory() && !visited.has(entry)) {
        visited.add(entry);
        queue.push(entry);
      }
    }
  }
  return true;
}

/**
 * Whether no one else can swap a temp folder, or anything in it: it and every folder above it are
 * this user's or the system's, and each lets no one else write or is sticky.
 */
function rootHoldsStill(root: string, uid: number): boolean {
  for (let folder = root; ; folder = path.dirname(folder)) {
    const stat = lstatSync(folder);
    const owner = stat.uid === uid || stat.uid === 0;
    const closed = (stat.mode & OTHERS_WRITE) === 0 || (stat.mode & 0o1000) !== 0;
    if (!stat.isDirectory() || !owner || !closed) return false;
    if (path.dirname(folder) === folder) return true;
  }
}

/**
 * Whether a path below a temp folder could only have been written by this user (see the module
 * note). Judged where the filesystem resolves it; a folder read as a tree (a search's root, a
 * wildcard's base) with everything below it. A path that is not there yet is judged by the nearest
 * folder above it that is: only someone who can write in that folder could make it. Any other
 * failed look-up answers no.
 *
 * @param target - An absolute path.
 * @param tree - Whether a folder is read with everything below it, not only named.
 */
export function writtenOnlyByThisUser(target: string, tree = true): boolean {
  try {
    let named = path.resolve(target);
    // A folder that stands in for a path not there yet is judged alone: the path is made in it.
    let climbed = false;
    for (;;) {
      let real: string;
      try {
        real = realpathSync.native(named);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return false;
        // A link that leads nowhere yet: whoever makes its target decides what it reads.
        if (lstatSyncOrNull(named) !== null) return false;
        const above = path.dirname(named);
        if (above === named) return false;
        named = above;
        climbed = true;
        continue;
      }
      const root = tempRootOf(real);
      if (root === undefined || !onlyThisUserWrote(real, root)) return false;
      const uid = process.getuid!();
      if (!rootHoldsStill(root, uid)) return false;
      return climbed || !tree || !lstatSync(real).isDirectory() || treeIsOwn(real, uid);
    }
  } catch {
    return false;
  }
}

/** A path's own entry, without following a link, or `null` when nothing is there. */
function lstatSyncOrNull(target: string): Stats | null {
  try {
    return lstatSync(target);
  } catch {
    return null;
  }
}
