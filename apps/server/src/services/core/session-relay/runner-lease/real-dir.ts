/**
 * Where a folder really is on this computer, for deciding whose it is.
 *
 * @module services/core/session-relay/runner-lease/real-dir
 */
import { lstatSync, realpathSync } from 'node:fs';
import path from 'node:path';

/**
 * A folder's real path in the file system's own spelling, also when it is not
 * made yet or deleted: the deepest part that exists is resolved and the rest
 * is added back, so a link on the way is followed.
 *
 * @param folder - The folder.
 * @returns `null` when it cannot be known: a part that exists cannot be
 *   resolved, a link that leads nowhere among them.
 */
export function realDirOf(folder: string): string | null {
  const absolute = path.resolve(folder);
  for (let at = absolute; ; at = path.dirname(at)) {
    try {
      return path.join(realpathSync.native(at), path.relative(at, absolute));
    } catch (error) {
      const gone = ['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '');
      if (!gone || at === path.dirname(at) || isThere(at)) return null;
    }
  }
}

/** Whether something is at this path, a link that leads nowhere included. */
function isThere(at: string): boolean {
  try {
    return lstatSync(at, { throwIfNoEntry: false }) !== undefined;
  } catch {
    return false;
  }
}

/**
 * The path from one folder down to another, compared as written.
 *
 * @param root - The upper folder.
 * @param target - The folder looked for under it.
 * @returns `''` for `root` itself, `undefined` when `target` is not inside.
 */
export function pathBelow(root: string, target: string): string | undefined {
  const rel = path.relative(root, target);
  return rel === '' || (rel.split(path.sep)[0] !== '..' && !path.isAbsolute(rel)) ? rel : undefined;
}
