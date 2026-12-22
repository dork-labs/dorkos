/**
 * Where a `..` after a named folder leads on disk (spec `fewer-asks` §8.2.1). The system follows a
 * link before it takes `..`, so `dl/../y`, with `dl` a link, names the folder above the link's
 * target, not the folder `dl` sits in; folding `..` away as text reads the wrong place. A path
 * whose `..` follows a wildcard cannot be followed without opening it, so it counts as reaching
 * outside words.
 *
 * @module services/runtimes/shared/tools/dot-dot-paths
 */
import { realpathSync } from 'node:fs';
import path from 'node:path';

/** A part that holds a wildcard. */
const WILDCARD = /[*?[{]/;

/**
 * Whether a written path takes a `..` after a named folder, the case text folding gets wrong.
 *
 * @param written - The path as written.
 */
export function climbsAfterName(written: string): boolean {
  const parts = written.split(/[\\/]+/);
  return parts.some(
    (part, at) => part === '..' && at > 0 && !['', '.', '..'].includes(parts[at - 1]!)
  );
}

/**
 * Where a written path leads when each `..` is taken on disk, from a folder; `[]` when it takes no
 * `..` after a named folder, `null` when a wildcard comes before one.
 *
 * @param from - The absolute folder a relative path is read from.
 * @param written - The path as written, `~` and variables already expanded.
 */
export function physicalPaths(from: string, written: string): string[] | null {
  if (!climbsAfterName(written)) return [];
  const start = path.isAbsolute(written) ? path.parse(path.resolve(from)).root : path.resolve(from);
  return climbFrom(start, written);
}

/**
 * Where the rest of a path leads from a folder, each `..` taken on disk; `null` when a wildcard
 * comes before one.
 *
 * @param start - The absolute folder to walk from.
 * @param rest - The rest of the path, relative to it.
 */
export function climbFrom(start: string, rest: string): string[] | null {
  const parts = rest.split(/[\\/]+/);
  const last = parts.lastIndexOf('..');
  let current = start;
  for (const [at, part] of parts.entries()) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      current = path.dirname(resolvedOrSelf(current));
      continue;
    }
    if (at < last && WILDCARD.test(part)) return null;
    current = path.join(current, part);
  }
  return [current];
}

/** Where a path resolves on disk, or the path itself when it is not there. */
function resolvedOrSelf(target: string): string {
  try {
    return realpathSync.native(target);
  } catch {
    return target;
  }
}
