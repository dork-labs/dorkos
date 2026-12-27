/**
 * Which folder a dev link may use (DOR-2696), and the refusal for each one it
 * may not.
 *
 * Where the path sits, then where it leads, is judged first, so every path
 * outside the folders DorkOS may use gets one refusal: a folder, a file, a link
 * (one that leads back inside too), or nothing at all.
 *
 * @module services/marketplace/dev-links/link-folder
 */
import { readdir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { isContained, resolveCanonicalPath } from '../../../lib/boundary.js';
import { DevLinkError } from './errors.js';

/**
 * The folder to link, checked: absolute, inside the boundary, not inside
 * DorkOS's own data, its own real path, and a readable directory.
 *
 * @param candidate - The path the caller sent.
 * @param roots - `boundary`: the canonical folder a link must sit inside;
 *   `dorkHome`: DorkOS's data directory.
 * @returns The folder, unchanged.
 * @throws {DevLinkError} When the folder can't be linked.
 */
export async function checkLinkFolder(
  candidate: string,
  roots: { boundary: string; dorkHome: string }
): Promise<string> {
  // A `..` is refused by its spelling: the caller sends the folder's own path.
  if (!path.isAbsolute(candidate) || candidate.split(/[\\/]/).includes('..')) {
    throw new DevLinkError('dev_link_path_not_real', 400, 'Use the full path to the folder.');
  }
  // Where the path itself sits, before anything is read from the disk. It is
  // compared as typed, which can only refuse: what is let through is judged below.
  if (!isContained(candidate, roots.boundary)) throw outsideRefusal();
  // Follows every link, a dangling one too. A path that can't be followed can't
  // be shown to be inside, so it is outside.
  const real = await resolveCanonicalPath(candidate).catch(() => null);
  if (real === null || !isContained(real, roots.boundary)) throw outsideRefusal();
  const home = await realpath(roots.dorkHome).catch(() => path.resolve(roots.dorkHome));
  if (isContained(real, home)) {
    throw new DevLinkError(
      'dev_link_path_not_allowed',
      403,
      "A folder inside DorkOS's own data can't be linked."
    );
  }
  const found = await stat(real).catch(() => null);
  if (found === null) {
    throw new DevLinkError('dev_link_path_not_allowed', 400, "That folder doesn't exist.");
  }
  if (real !== candidate) {
    // Safe to name: it is inside the folders DorkOS may use.
    throw new DevLinkError(
      'dev_link_path_not_real',
      400,
      `That path is a link. Use ${real} instead.`,
      { realPath: real }
    );
  }
  if (!found.isDirectory() || !(await readable(real))) {
    throw new DevLinkError(
      'dev_link_path_not_allowed',
      400,
      "That path isn't a folder DorkOS can read."
    );
  }
  return real;
}

/** The one refusal for a path that sits, or leads, outside the folders DorkOS may use. */
function outsideRefusal(): DevLinkError {
  return new DevLinkError(
    'dev_link_path_not_allowed',
    403,
    'That folder is outside the folders DorkOS may use.'
  );
}

/** Whether a directory can be listed. */
async function readable(dir: string): Promise<boolean> {
  return readdir(dir).then(
    () => true,
    () => false
  );
}
