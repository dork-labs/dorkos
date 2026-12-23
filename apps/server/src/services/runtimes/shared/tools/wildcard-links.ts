/**
 * The links a wildcard reads through (spec `fewer-asks` §8.2.1). The shell opens `*` through a
 * link as if it were a folder, so `cat *` and its deeper forms in an agent's own folder read where
 * a link there leads. A link is judged by where it leads, part by part at the pattern's own depth;
 * a search that does not follow links never reads through one, and one that does is judged by
 * `outside-file-links.ts`.
 *
 * Errs toward marking: a name that may match counts, a link that cannot be resolved marks, and so
 * does a walk past its caps or its time.
 *
 * @module services/runtimes/shared/tools/wildcard-links
 */
import { readdirSync, realpathSync, statSync, type Dirent } from 'node:fs';
import path from 'node:path';
import { partMatcher } from './outside-file-patterns.js';

/** How many links out of the own folder one call's wildcards follow before it marks. */
const MAX_LINKS = 2000;
/** How many names one call's wildcards read before it marks. */
const MAX_NAMES = 100_000;
/** How long one call's wildcards may walk before it marks, in ms: it runs on the server's thread. */
const MAX_WALK_MS = 500;
/** How many names are read between looks at the clock. */
const CLOCK_EVERY = 256;

/**
 * What one call's wildcards may spend between them, and the folders they have read: every
 * pattern in the call shares it, so a line of many patterns costs no more than one.
 */
export interface WalkBudget {
  /** Set by the first walk, so building the call's tests spends none of it. */
  deadline: number | undefined;
  links: number;
  names: number;
  readonly listed: Map<string, Dirent[]>;
  /** Each pattern's answer, by its base and parts: a second look at it costs nothing. */
  readonly answers: Map<string, boolean>;
}

/** A fresh budget for one call. */
export function newWalkBudget(): WalkBudget {
  return { deadline: undefined, links: 0, names: 0, listed: new Map(), answers: new Map() };
}

/** How a wildcard's links are judged. */
export interface WildcardLinkTests {
  /** Whether a resolved path holds outside words. */
  leadsOut: (real: string) => boolean;
  /** Whether a resolved path stays inside the agent's own folder: below it, nothing new is judged. */
  stays: (real: string) => boolean;
  /** The call's shared allowance; absent, this pattern gets its own. */
  budget?: WalkBudget;
  /**
   * Whether a real folder is in an own folder or on the way down to one: from a base above the
   * own folder, the walk goes no wider (another repo's links are not the agent's). Absent, all.
   */
  enters?: (real: string) => boolean;
}

/**
 * Whether a wildcard reads through a link that leads somewhere `leadsOut` says holds outside
 * words. Every link it may open is judged by where it leads, a hidden one included, since a
 * person's shell may be set to open hidden names; the walk goes into a hidden folder only when the
 * pattern spells its dot. `**` does not recurse into a link but opens it once, as `*` would; zsh's
 * `***`, which recurses through links, marks.
 *
 * @param base - The folder before the pattern's first wildcard, as written.
 * @param rest - The pattern's parts from its first wildcard on.
 * @param tests - Where a link leads out, where it stays home, and the call's allowance.
 */
export function wildcardLinksLeadOut(
  base: string,
  rest: readonly string[],
  tests: WildcardLinkTests
): boolean {
  const budget = tests.budget ?? newWalkBudget();
  const key = `${base}\0${rest.join('\0')}`;
  const known = budget.answers.get(key);
  if (known !== undefined) return known;
  budget.deadline ??= Date.now() + MAX_WALK_MS;
  const answer = walk(base, rest, tests, budget);
  budget.answers.set(key, answer);
  return answer;
}

/** {@link wildcardLinksLeadOut}'s walk, under the call's allowance. */
function walk(
  base: string,
  rest: readonly string[],
  tests: WildcardLinkTests,
  budget: WalkBudget
): boolean {
  const { leadsOut, stays } = tests;
  const deadline = budget.deadline!;
  if (rest.some((part) => /\*{3}/.test(part))) return true;
  const matchers = rest.map((part) => partMatcher(part));
  let read = 0;
  const seen = new Set<string>();
  // `through`: reached through a link out, so every name below is judged where it is.
  const queue: Array<{ folder: string; at: number; through: boolean }> = [];
  try {
    // A base reached through a link from outside the own folder is judged like a link's target.
    const realBase = resolvedOrNull(base);
    if (realBase === null) return false;
    const moved = realBase !== path.resolve(base) && !stays(realBase);
    queue.push({ folder: realBase, at: 0, through: moved });
    for (let next = 0; next < queue.length; next += 1) {
      if (Date.now() > deadline) return true;
      const { folder, at, through } = queue[next]!;
      const key = `${at}\0${through}\0${folder}`;
      if (at >= rest.length || seen.has(key)) continue;
      seen.add(key);
      const part = rest[at]!;
      const deep = part === '**';
      if (deep) queue.push({ folder, at: at + 1, through });
      const entries = listed(folder, budget);
      if (entries === null) return true;
      for (const dirent of entries) {
        if ((read += 1) % CLOCK_EVERY === 0 && Date.now() > deadline) return true;
        const link = dirent.isSymbolicLink();
        // A plain file reached without a link out leads nowhere and opens nothing below it.
        if (!through && dirent.isFile()) continue;
        const name = dirent.name;
        const hidden = name.startsWith('.') && !part.startsWith('.');
        if (hidden && !link) continue;
        // A `[…]` is not read here (classes, a leading `]`, negation): it may match any name.
        if (!deep && !part.includes('[') && !matchers[at]!(name)) continue;
        let entry = path.join(folder, name);
        let isFolder = dirent.isDirectory();
        let out = false;
        if (link) {
          entry = realpathSync.native(entry);
          if (leadsOut(entry)) return true;
          out = !stays(entry);
          if (out && (budget.links += 1) > MAX_LINKS) return true;
          if (hidden) continue;
          isFolder = statSync(entry).isDirectory();
        } else if (through && leadsOut(entry)) {
          return true;
        }
        if (!isFolder) continue;
        // Not into a sibling of the own folder, unless a link out brought the walk here.
        if (!link && !through && tests.enters && !tests.enters(entry)) continue;
        // `**` does not recurse into a link: it opens it once, as `*` (bash without globstar) does.
        queue.push({ folder: entry, at: deep && !link ? at : at + 1, through: through || out });
      }
    }
    return false;
  } catch {
    return true;
  }
}

/** A folder's entries, read once per call and counted once; `null` past the call's allowance. */
function listed(folder: string, budget: WalkBudget): Dirent[] | null {
  let entries = budget.listed.get(folder);
  if (entries === undefined) {
    entries = entriesIn(folder);
    budget.listed.set(folder, entries);
    budget.names += entries.length;
  }
  return budget.names > MAX_NAMES ? null : entries;
}

/** Where a folder resolves, or `null` when it is not there: a wildcard then opens to nothing. */
function resolvedOrNull(folder: string): string | null {
  try {
    return realpathSync.native(folder);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return null;
    throw error;
  }
}

/** The entries in a folder; none when it is not there, since a wildcard then opens to nothing. */
function entriesIn(folder: string): Dirent[] {
  try {
    return readdirSync(folder, { withFileTypes: true });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return [];
    throw error;
  }
}
