/**
 * On Linux, name every existing match of each deny glob as an exact deny key,
 * beside the glob.
 *
 * Measured on Codex 0.180: for each exact `deny` or `read` key, Codex holds
 * every writable folder above it in place for the whole command. Each existing
 * match is named exactly, so it gets the same treatment as an exact entry, and
 * the glob stays, so a file that appears later is hidden too. A link that
 * matches is named by its real path, where its rule holds however it is reached.
 *
 * Which globs: deep ones (a base folder, then `**`, then a name; a folder
 * pattern with its contents key), grouped by base as on macOS (`deep-glob-scan.ts`), and
 * shallow ones (glob characters only in the last name, such as
 * `<home>/.claude.json*`), whose base folder is listed without going deeper.
 * A base inside a folder the agent works in is scanned on every call. Every
 * other base uses the background result and its folder watch, and only when a
 * command may write everywhere: below that it can't write there.
 *
 * The keys are literal paths. The caller runs `codexExactKeys` after this, so
 * a literal that holds a glob character is written as a scoped key.
 *
 * Fail closed: when a base that must be covered has no result this can vouch
 * for, or when the keys added would pass {@link MAX_LINUX_GLOB_MATCHES}, the
 * start refuses with `CodexHiddenPathsUnheldError`. A base that must be
 * covered is every working base, and at `everywhere` every base. No result is
 * a base this process can't look at or list, a scan that failed, timed out or
 * met a folder the person shut, and every background result
 * `backgroundFiles` can't vouch for; only a base that is no longer there names
 * nothing instead. A background base that is not ready yet is waited for, up
 * to `waitMs`.
 *
 * Never scanned: `node_modules` and `.git/objects` (as on macOS), and folders
 * the profile already denies whole. Links are not followed; a link that
 * matches, or that sits inside a matching folder, is found beside the scan
 * (`deep-glob-rg.ts`) and named by its real path. A tracked `.npmrc`
 * gets its exact key like any other match: its glob hides it here anyway.
 *
 * @module services/runtimes/codex/policy/linux-glob-matches
 */
import fs from 'node:fs';
import path from 'node:path';
import { ripgrepScanner, type DeepGlobScanner } from './deep-glob-rg.js';
import {
  GLOB,
  backgroundFiles,
  deepPatternsByBase,
  deniedWholeUnder,
  globsFor,
  matchOf,
  neverScanned,
  runningBackgroundScan,
  tailSource,
  within,
  type Access,
  type DeepPattern,
} from './deep-glob-scan.js';
import { CodexHiddenPathsUnheldError } from './full-start-hidden-paths.js';

/**
 * The most exact keys one render may add. Past it the start refuses rather
 * than leave some matches' folders free.
 *
 * @internal Exported for testing.
 */
export const MAX_LINUX_GLOB_MATCHES = 8192;

/** How long a background base's scan is waited for by default. */
const DEFAULT_WAIT_MS = 30_000;

/** What {@link withLinuxGlobMatches} needs beyond the entries. */
export interface LinuxGlobMatchOptions {
  /** What a command at this level may write: nothing, the working folders, or everything. */
  writable: 'none' | 'working' | 'everywhere';
  /** Folders the agent works in: a base inside one is scanned on every call. */
  working: readonly string[];
  /** How to scan; the vendored `rg` by default. */
  scanner?: DeepGlobScanner;
  /** The clock; tests pass their own. */
  now?: () => number;
  /** How long to wait for a background base's scan; 30 s by default. */
  waitMs?: number;
}

/** One base to cover: the deep patterns found under it, or a shallow name listed in it. */
interface Base {
  readonly base: string;
  readonly deep: DeepPattern[];
  /** Shallow names, as regexes over one entry name. */
  readonly shallow: RegExp[];
}

/** The class characters a fixed part is written with: `[c]` for each of these. */
const CLASSED = '*?[{}';

/**
 * The literal folder a key's fixed part names, reading each one-character
 * class `codexGlobLiteral` writes as its character. `undefined` when any other
 * glob character is in it, so it names no single folder.
 *
 * @param fixed - The part of a key before its glob.
 * @internal Exported for testing.
 */
export function literalFixedPart(fixed: string): string | undefined {
  let out = '';
  for (let at = 0; at < fixed.length; at += 1) {
    const char = fixed[at]!;
    if (char === '[' && fixed[at + 2] === ']' && CLASSED.includes(fixed[at + 1] ?? '')) {
      out += fixed[at + 1];
      at += 2;
    } else if (CLASSED.includes(char)) return undefined;
    else out += char;
  }
  return out;
}

/** The shallow deny globs, by base: a `*` only in the last name, no `**`. */
function shallowByBase(entries: Readonly<Record<string, Access>>): Map<string, RegExp[]> {
  const byBase = new Map<string, RegExp[]>();
  for (const [key, access] of Object.entries(entries)) {
    if (access !== 'deny' || key.includes('**')) continue;
    const cut = key.lastIndexOf('/');
    const name = key.slice(cut + 1);
    // Only `*` is read as a wildcard in a name, as the deep patterns read it.
    if (cut <= 0 || !name.includes('*') || GLOB.test(name.replaceAll('*', ''))) continue;
    const base = literalFixedPart(key.slice(0, cut));
    if (base === undefined) continue;
    byBase.set(base, [...(byBase.get(base) ?? []), new RegExp(`^${tailSource(name)}$`)]);
  }
  return byBase;
}

/** Every base with a deny glob, deep and shallow together. */
function basesOf(entries: Readonly<Record<string, Access>>): Base[] {
  const bases = new Map<string, Base>();
  const at = (base: string) => {
    const found = bases.get(base) ?? { base, deep: [], shallow: [] };
    bases.set(base, found);
    return found;
  };
  for (const [base, byTail] of deepPatternsByBase(entries, literalFixedPart))
    at(base).deep.push(...byTail.values());
  for (const [base, names] of shallowByBase(entries)) at(base).shallow.push(...names);
  return [...bases.values()];
}

/**
 * The entries of `base` a shallow name matches, as absolute paths, or `null`
 * when the folder can't be read. A missing base has none.
 */
function listedMatches(base: string, names: readonly RegExp[]): string[] | null {
  let listed: fs.Dirent[];
  try {
    listed = fs.readdirSync(base, { withFileTypes: true });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === 'ENOENT' || code === 'ENOTDIR' ? [] : null;
  }
  return listed
    .filter((entry) => names.some((name) => name.test(entry.name)))
    .map((entry) => `${base}/${entry.name}`);
}

/**
 * What `base` is now: a folder, something else, not there, or a path this
 * process can't look at (`unreadable`).
 */
function baseKind(base: string): 'folder' | 'other' | 'gone' | 'unreadable' {
  try {
    return fs.statSync(base).isDirectory() ? 'folder' : 'other';
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === 'ENOENT' || code === 'ENOTDIR' ? 'gone' : 'unreadable';
  }
}

/** Whether `file` is a link itself. */
function isLink(file: string): boolean {
  try {
    return fs.lstatSync(file).isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * The path a match is named by: the match itself, or for a link its real path,
 * where the rule holds whatever way it is reached. `undefined` when it is a
 * link that leads nowhere.
 */
function heldPath(file: string): string | undefined {
  if (!isLink(file)) return file;
  try {
    return fs.realpathSync.native(file);
  } catch {
    return undefined;
  }
}

/**
 * The literal paths a deep base's found files name: each file, or its matching
 * folder, and a link inside that folder too, whose real path may be elsewhere.
 */
function deepMatches(
  base: string,
  files: readonly string[],
  patterns: readonly DeepPattern[],
  deniedWhole: readonly string[]
): string[] {
  const found: string[] = [];
  for (const file of files) {
    const relative = path.relative(base, file).split(path.sep).join('/');
    if (
      relative === '..' ||
      relative.startsWith('../') ||
      path.isAbsolute(relative) ||
      neverScanned(relative)
    )
      continue;
    if (deniedWhole.some((dir) => within(relative, dir))) continue;
    for (const pattern of patterns) {
      // Folder patterns include the slash before their contents. The scan
      // also returns the folder itself, even when it has no files yet.
      const match = matchOf(pattern, pattern.folder ? relative + '/' : relative);
      if (match === undefined) continue;
      found.push(`${base}/${match}`);
      if (match !== relative && isLink(file)) found.push(file);
    }
  }
  return found;
}

/** Wait for `running`, or `ms`, whichever comes first. */
async function waitAtMost(running: readonly Promise<void>[], ms: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const elapsed = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms);
    timer.unref();
  });
  await Promise.race([Promise.all(running), elapsed]);
  clearTimeout(timer);
}

/**
 * The entries with an exact deny key beside each deny glob for every path it
 * matches now, so Codex holds the folders above each match for the turn.
 *
 * @param entries - The rendered profile filesystem entries, exact paths literal.
 * @param options - What a command may write, the working folders, and how to scan.
 * @returns A new table: every entry kept, each match's exact key added.
 * @throws {CodexHiddenPathsUnheldError} When a base that must be covered has
 *   no result to vouch for, or the keys added would pass
 *   {@link MAX_LINUX_GLOB_MATCHES}.
 */
export async function withLinuxGlobMatches(
  entries: Readonly<Record<string, Access>>,
  options: LinuxGlobMatchOptions
): Promise<Record<string, Access>> {
  const result: Record<string, Access> = { ...entries };
  const { writable } = options;
  if (writable === 'none') return result;
  const scanner = options.scanner ?? ripgrepScanner;
  const now = options.now ?? Date.now;
  const unheld: string[] = [];
  // Each base's matches, as literal paths.
  const matches = new Map<string, string[]>();
  // The one rule for every base that must be covered: its matches are named,
  // or, with no result to vouch for (`null`), the start refuses, unless the
  // base is no longer there and so holds nothing to name.
  const settle = (base: string, paths: readonly string[] | null) => {
    if (paths === null) {
      if (baseKind(base) !== 'gone') unheld.push(base);
      return;
    }
    const held = paths.flatMap((file) => heldPath(file) ?? []);
    if (held.length > 0) matches.set(base, [...(matches.get(base) ?? []), ...held]);
  };
  const named = (base: string, files: readonly string[] | null, patterns: DeepPattern[]) =>
    files && deepMatches(base, files, patterns, deniedWholeUnder(base, entries));
  const waiting: Array<{ base: string; patterns: DeepPattern[]; globs: string[] }> = [];
  const wholeDenied = Object.keys(entries).filter(
    (key) => entries[key] === 'deny' && !GLOB.test(key)
  );
  for (const { base, deep, shallow } of basesOf(entries)) {
    const working = options.working.some((folder) => within(base, folder));
    if (!working && writable !== 'everywhere') continue;
    if (wholeDenied.some((dir) => within(base, dir))) continue;
    if (shallow.length > 0) settle(base, listedMatches(base, shallow));
    if (deep.length === 0) continue;
    const kind = baseKind(base);
    if (kind === 'unreadable') settle(base, null);
    if (kind !== 'folder') continue;
    const globs = globsFor(base, deep, entries);
    if (working) settle(base, named(base, scanner.files(base, globs), deep));
    else {
      const files = backgroundFiles(base, deep, globs, scanner, now);
      if (files !== null || baseKind(base) === 'gone') settle(base, named(base, files, deep));
      else waiting.push({ base, patterns: deep, globs });
    }
  }
  // A background base not ready yet: wait for its scan once, then look again.
  const running = waiting.flatMap(({ base, globs }) => runningBackgroundScan(base, globs) ?? []);
  if (running.length > 0) await waitAtMost(running, options.waitMs ?? DEFAULT_WAIT_MS);
  for (const { base, patterns, globs } of waiting)
    settle(base, named(base, backgroundFiles(base, patterns, globs, scanner, now), patterns));
  const atFull = writable === 'everywhere';
  if (unheld.length > 0) throw new CodexHiddenPathsUnheldError([...new Set(unheld)].sort(), atFull);
  const added = new Set([...matches.values()].flat().filter((match) => result[match] !== 'deny'));
  if (added.size > MAX_LINUX_GLOB_MATCHES)
    throw new CodexHiddenPathsUnheldError([...matches.keys()].sort(), atFull);
  for (const match of added) result[match] = 'deny';
  return result;
}
