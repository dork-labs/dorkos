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

/** Whether a path part names a folder, not `.`, `..` or the empty part of `//`. */
function isName(part: string): boolean {
  return !['', '.', '..'].includes(part);
}

/**
 * The index of the first `..` that comes after a named folder, however many `.` and `/` sit
 * between them, or -1.
 *
 * @param parts - The path's parts.
 */
export function firstClimbAfterName(parts: readonly string[]): number {
  let named = false;
  for (const [at, part] of parts.entries()) {
    if (part === '..' && named) return at;
    if (isName(part)) named = true;
  }
  return -1;
}

/**
 * Whether a written path takes a `..` after a named folder, the case text folding gets wrong.
 *
 * @param written - The path as written.
 */
function climbsAfterName(written: string): boolean {
  return firstClimbAfterName(written.split(/[\\/]+/)) !== -1;
}

/**
 * Whether a relative path climbs out of the folder it is read from. That folder may be a link
 * the shell `cd`'d through, so its `..` is the folder above where the link leads.
 *
 * @param written - The path as written.
 */
export function climbsFromStart(written: string): boolean {
  return !path.isAbsolute(written) && written.split(/[\\/]+/).includes('..');
}

/**
 * Where a written path leads when each `..` is taken on disk, from a folder; `[]` when it takes no
 * `..` that text folding could get wrong, `null` when a wildcard comes before one.
 *
 * @param from - The absolute folder a relative path is read from.
 * @param written - The path as written, `~` and variables already expanded.
 */
export function physicalPaths(from: string, written: string): string[] | null {
  if (!climbsAfterName(written) && !climbsFromStart(written)) return [];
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
