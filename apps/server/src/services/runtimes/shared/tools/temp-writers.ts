/**
 * Who could have written a path under a temp folder (spec `fewer-asks` §8.2.1). Anyone may make a
 * file or folder in a shared temp folder, so a name there proves nothing about whose words it
 * holds. A path below one reads as ours only when this user owns it and every folder above it up
 * to the temp folder, no such folder lets anyone else write, and a file has no second name (a hard
 * link to a file from elsewhere). A path not there yet is judged by the folder it would be made
 * in. Anything else, a failed look-up among them, counts as someone else's.
 *
 * @module services/runtimes/shared/tools/temp-writers
 */
import { lstatSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Write bits for the group and everyone else. */
const OTHERS_WRITE = 0o022;

/** The temp folders a path is judged against, as written and as the filesystem resolves them. */
function tempRoots(): string[] {
  // eslint-disable-next-line no-restricted-syntax -- CLAUDE_CODE_TMPDIR is the Claude Code CLI's own variable, mirrored here, not a DorkOS setting env.ts models
  const cliTemp = process.env.CLAUDE_CODE_TMPDIR;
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
  return [...new Set(roots.flatMap(withResolved))];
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
  const own = lstatSync(real);
  if (own.uid !== uid) return false;
  if (own.isFile()) {
    if (own.nlink !== 1) return false;
  } else if (!own.isDirectory() || (own.mode & OTHERS_WRITE) !== 0) {
    return false;
  }
  for (let folder = path.dirname(real); folder !== stopAt; folder = path.dirname(folder)) {
    const stat = lstatSync(folder);
    if (!stat.isDirectory() || stat.uid !== uid || (stat.mode & OTHERS_WRITE) !== 0) return false;
  }
  return true;
}

/**
 * Whether a path below a temp folder could only have been written by this user (see the module
 * note). Judged where the filesystem resolves it. A path that is not there yet is judged by the
 * nearest folder above it that is: only someone who can write in that folder could make it. Any
 * other failed look-up answers no.
 *
 * @param target - An absolute path.
 */
export function writtenOnlyByThisUser(target: string): boolean {
  try {
    let named = path.resolve(target);
    for (;;) {
      try {
        const real = realpathSync.native(named);
        const root = tempRootOf(real);
        return root !== undefined && onlyThisUserWrote(real, root);
      } catch (error) {
        const above = path.dirname(named);
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || above === named) return false;
        named = above;
      }
    }
  } catch {
    return false;
  }
}
