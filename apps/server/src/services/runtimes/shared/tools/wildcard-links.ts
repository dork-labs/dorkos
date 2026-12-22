/**
 * The links a wildcard reads through (spec `fewer-asks` §8.2.1). The shell opens `*` through a
 * link as if it were a folder, so `cat *` and its deeper forms in an agent's own folder read where a link there
 * leads. A link is judged by where it leads, part by part at the pattern's own depth; a search
 * that does not follow links never reads through one, and one that does is judged by
 * `outside-file-links.ts`.
 *
 * Errs toward marking: a name that may match counts, a link that cannot be resolved marks, and so
 * does a walk past its caps.
 *
 * @module services/runtimes/shared/tools/wildcard-links
 */
import { lstatSync, readdirSync, realpathSync, type Stats } from 'node:fs';
import path from 'node:path';
import { partMatches } from './outside-file-patterns.js';

/** How many links one wildcard is followed through before it counts as reaching outside words. */
const MAX_LINKS = 2000;
/** How many names one wildcard is matched against before it counts as reaching outside words. */
const MAX_NAMES = 20_000;

/**
 * Whether a wildcard reads through a link that leads somewhere `leadsOut` says holds outside
 * words.
 *
 * @param base - The folder before the pattern's first wildcard, as written.
 * @param rest - The pattern's parts from its first wildcard on.
 * @param leadsOut - Whether a resolved path holds outside words.
 */
export function wildcardLinksLeadOut(
  base: string,
  rest: readonly string[],
  leadsOut: (real: string) => boolean
): boolean {
  let links = 0;
  let names = 0;
  const seen = new Set<string>();
  const queue: Array<{ folder: string; at: number }> = [{ folder: base, at: 0 }];
  try {
    for (let next = 0; next < queue.length; next += 1) {
      const { folder, at } = queue[next]!;
      const key = `${at}\0${folder}`;
      if (at >= rest.length || seen.has(key)) continue;
      seen.add(key);
      const part = rest[at]!;
      if (part === '**') queue.push({ folder, at: at + 1 });
      const entries = namesIn(folder);
      for (const name of entries) {
        names += 1;
        if (names > MAX_NAMES) return true;
        if (part !== '**' && !partMatches(part, name)) continue;
        let entry = path.join(folder, name);
        let stat: Stats = lstatSync(entry);
        if (stat.isSymbolicLink()) {
          links += 1;
          if (links > MAX_LINKS) return true;
          entry = realpathSync.native(entry);
          if (leadsOut(entry)) return true;
          stat = lstatSync(entry);
        }
        if (!stat.isDirectory()) continue;
        queue.push({ folder: entry, at: part === '**' ? at : at + 1 });
      }
    }
    return false;
  } catch {
    return true;
  }
}

/** The names in a folder; none when it is not there, since a wildcard then opens to nothing. */
function namesIn(folder: string): string[] {
  try {
    return readdirSync(folder);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return [];
    throw error;
  }
}
