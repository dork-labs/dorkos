/**
 * Finding the files a profile's deep deny globs (a base folder, then `**`,
 * then a name) match, shared by the macOS profile (`expand-deep-globs.ts`)
 * and the Linux one (`linux-glob-matches.ts`).
 *
 * The deep keys are grouped by base folder. A base inside a folder the agent
 * works in is scanned by its caller on every render. Every other base is
 * scanned in the background at most every {@link BACKGROUND_SCAN_EVERY_MS},
 * and a folder watch keeps that result current: each render first looks at
 * the paths that changed since the last one. A background result is `null`
 * whenever it can't be vouched for (see {@link backgroundFiles}).
 *
 * What is never scanned: symlinks (`rg` doesn't follow them), `node_modules`
 * (public package files) and git's content-addressed objects (whose hex names
 * can match no protected name).
 *
 * @module services/runtimes/codex/policy/deep-glob-scan
 */
import fs from 'node:fs';
import path from 'node:path';
import type { DeepGlobScanner } from './deep-glob-rg.js';
import { resetTrackedLookups, settleTrackedLookups } from './tracked-npmrc.js';

/** What a profile key gives: read-only, or hidden. */
export type Access = 'read' | 'deny';

/**
 * How often, at most, a background base is scanned again.
 *
 * @internal Exported for testing.
 */
export const BACKGROUND_SCAN_EVERY_MS = 5 * 60_000;
/**
 * A background result older than this is not used; the base keeps its globs.
 *
 * @internal Exported for testing.
 */
export const BACKGROUND_RESULT_MAX_AGE_MS = 15 * 60_000;
/** The most changed paths a watch holds between renders; past it, a fresh scan. */
const MAX_WATCHED_CHANGES = 20_000;
/**
 * The most entries looked through in one changed folder; past it, a fresh scan.
 *
 * @internal Exported for testing.
 */
export const MAX_FOLDER_WALK = 2_000;
/**
 * How long after it is first seen a changed folder is looked through again on
 * every render, for a scanner whose watch may not see into it at first. Its
 * last look is at least this long after it was seen.
 *
 * @internal Exported for testing.
 */
export const YOUNG_FOLDER_MS = 10_000;

/** Where a deep glob splits into its base folder and the name it matches. */
const DEEP = '/**/';
/** A deep folder rule's companion key, which covers the folder's contents. */
const CONTENTS = '/**';
/** Characters that make a profile key a glob rather than a literal path. */
export const GLOB = /[*?[\]{}]/;
/**
 * Folders never scanned, at any depth: `node_modules` holds public package
 * files, and git's objects are named by hash, so no protected name matches.
 */
const NEVER_SCANNED = ['node_modules', '.git/objects'];

/** One name a base's deep keys match, as a file or as a folder and its contents. */
export interface DeepPattern {
  /** The name matched, as written after `**`; `*` matches within one name. */
  readonly tail: string;
  /** Whether the name is a folder refused whole. */
  readonly folder: boolean;
  /** The profile keys this pattern stands for. */
  readonly keys: string[];
  /** File: the matching path. Folder: the matching folder above a path. */
  readonly match: RegExp;
}

/** One background base: its last result, the scan in flight, and the watch keeping it current. */
interface BackgroundScan {
  /** The last finished result, or none when it can't be vouched for. */
  files?: Set<string>;
  /** The folders the finished scan skipped (its `!` globs). */
  skipped?: readonly string[];
  finishedAt?: number;
  startedAt?: number;
  running?: Promise<void>;
  watch?: { close(): void };
  /** Paths changed since the last render looked, relative to the base. */
  changed: Set<string>;
  /** Paths changed since the running scan started; replayed when it lands. */
  sinceStart?: Set<string>;
  /** Changed folders still looked through on every render, with when each was first seen. */
  young: Map<string, number>;
  /** Bumped whenever the watch loses track; a scan from before is thrown away. */
  generation: number;
}

const background = new Map<string, BackgroundScan>();

/**
 * A name with `*` wildcards as a regex body: `*` matches within one path
 * segment, every other character as itself.
 *
 * @param tail - The name, as written in the key.
 */
export function tailSource(tail: string): string {
  return tail
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('[^/]*');
}

/**
 * Where `relative` matches the pattern: the file itself, or for a folder
 * pattern the matching folder above it. `undefined` when it doesn't match.
 *
 * @param pattern - What a base's deep keys match.
 * @param relative - A path relative to the base, `/`-separated.
 */
export function matchOf(pattern: DeepPattern, relative: string): string | undefined {
  const found = pattern.match.exec(relative);
  return found === null ? undefined : pattern.folder ? found[1] : relative;
}

/**
 * Whether `dir` is a real folder this process can see.
 *
 * @param dir - An absolute path.
 */
export function isFolder(dir: string): boolean {
  try {
    return fs.statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Whether `dir` is `root` or inside it.
 *
 * @param dir - An absolute path.
 * @param root - An absolute folder.
 */
export function within(dir: string, root: string): boolean {
  return dir === root || dir.startsWith(`${root}/`);
}

/**
 * Whether a path relative to a base lies in a folder that is never scanned.
 *
 * @param relative - A path relative to a base, `/`-separated.
 */
export function neverScanned(relative: string): boolean {
  return NEVER_SCANNED.some(
    (dir) => relative === dir || relative.startsWith(`${dir}/`) || relative.includes(`/${dir}/`)
  );
}

/** A key's fixed part as the base folder it names: as written, when it holds no glob character. */
function plainBase(fixed: string): string | undefined {
  return GLOB.test(fixed) ? undefined : fixed;
}

/**
 * Group the deep deny keys by base folder, merging a folder rule with its
 * contents key.
 *
 * @param entries - The rendered profile filesystem entries.
 * @param readBase - The literal folder a key's fixed part names, or
 *   `undefined` to leave the key alone. By default only a fixed part with no
 *   glob character is read, as written.
 */
export function deepPatternsByBase(
  entries: Readonly<Record<string, Access>>,
  readBase: (fixed: string) => string | undefined = plainBase
): Map<string, Map<string, DeepPattern>> {
  const byBase = new Map<string, Map<string, DeepPattern>>();
  for (const key of Object.keys(entries)) {
    const at = key.indexOf(DEEP);
    if (at <= 0 || entries[key] !== 'deny') continue;
    const base = readBase(key.slice(0, at));
    if (base === undefined) continue;
    let tail = key.slice(at + DEEP.length);
    const contents = tail.endsWith(CONTENTS);
    if (contents) tail = tail.slice(0, -CONTENTS.length);
    if (tail.length === 0 || tail.includes('**')) continue;
    const patterns = byBase.get(base) ?? new Map<string, DeepPattern>();
    const existing = patterns.get(tail);
    const folder = contents || existing?.folder === true || `${key}${CONTENTS}` in entries;
    const body = tailSource(tail);
    const match = folder ? new RegExp(`^((?:.*/)?${body})/`) : new RegExp(`(^|/)${body}$`);
    patterns.set(tail, { tail, folder, match, keys: [...(existing?.keys ?? []), key] });
    byBase.set(base, patterns);
  }
  return byBase;
}

/**
 * The folders under `base` the profile already denies whole, relative to it.
 *
 * @param base - A literal base folder.
 * @param entries - The rendered profile filesystem entries.
 */
export function deniedWholeUnder(
  base: string,
  entries: Readonly<Record<string, Access>>
): string[] {
  return Object.keys(entries)
    .filter((key) => entries[key] === 'deny' && !GLOB.test(key) && key.startsWith(`${base}/`))
    .map((key) => key.slice(base.length + 1));
}

/**
 * The `rg` globs for a base: every pattern, then everything never scanned.
 *
 * @param base - A literal base folder.
 * @param patterns - What the base's deep keys match.
 * @param entries - The rendered profile filesystem entries.
 */
export function globsFor(
  base: string,
  patterns: readonly DeepPattern[],
  entries: Readonly<Record<string, Access>>
): string[] {
  const include = patterns.map((p) => (p.folder ? `**/${p.tail}/**` : `**/${p.tail}`));
  // A folder the profile already denies whole needs no scan: its files are covered.
  const deniedWhole = deniedWholeUnder(base, entries).map((dir) => `!${dir}/**`);
  return [...include, ...NEVER_SCANNED.map((dir) => `!**/${dir}/**`), ...deniedWhole];
}

/** Forget a background result the watch can no longer vouch for, and stop the watch. */
function loseTrack(scan: BackgroundScan): void {
  scan.generation += 1;
  scan.files = undefined;
  scan.watch?.close();
  scan.watch = undefined;
  scan.changed.clear();
  scan.young.clear();
  scan.sinceStart = undefined;
}

/** Note one path the watch saw change; too many, or an unnamed one, loses track. */
function noteChange(scan: BackgroundScan, name: string | null): void {
  if (name === null || scan.changed.size >= MAX_WATCHED_CHANGES) return loseTrack(scan);
  const relative = name.split(path.sep).join('/');
  if (neverScanned(relative)) return;
  scan.changed.add(relative);
  scan.sinceStart?.add(relative);
}

/**
 * Whether a folder that could not be read leaves a result that can't be
 * vouched for, as a full scan reads it (`rgOutcome`): one that went away, or
 * that the agent can't open either (a privacy block, or another owner's), holds
 * nothing to name; one the person owns but has shut by its mode bits can be
 * opened again with `chmod`, and any other error can't be told.
 */
function cannotVouch(dir: string, error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'EPERM') return false;
  if (code !== 'EACCES') return true;
  try {
    return fs.lstatSync(dir).uid === process.getuid?.();
  } catch {
    return true;
  }
}

/**
 * Bring a result up to date with paths that changed under `base`: a path
 * that is gone takes everything under it; a file that matches is added; a
 * folder (made, or moved in with its contents) is looked through, and noted in
 * `young` at `at` when given. `false` when a folder is too big to look through
 * or can't be read ({@link cannotVouch}), so the result can't be vouched for.
 */
function applyChanges(
  files: Set<string>,
  base: string,
  patterns: readonly DeepPattern[],
  changed: Iterable<string>,
  young?: { folders: Map<string, number>; at: number }
): boolean {
  // The Linux scan also includes empty folders and links that name a
  // protected folder. Collect the link itself without walking through it.
  const protectedFolder = (dir: string) =>
    process.platform === 'linux' && patterns.some((p) => p.folder && matchOf(p, dir + '/') === dir);
  const matches = (relative: string, link: boolean) =>
    patterns.some((p) => matchOf(p, relative) !== undefined) || (link && protectedFolder(relative));
  for (const relative of changed) {
    const full = `${base}/${relative}`;
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(full);
    } catch {
      files.delete(full);
      for (const file of files) if (file.startsWith(`${full}/`)) files.delete(file);
      continue;
    }
    if (!stat.isDirectory()) {
      if (matches(relative, stat.isSymbolicLink())) files.add(full);
      continue;
    }
    if (young !== undefined && !young.folders.has(relative)) young.folders.set(relative, young.at);
    const stack = [relative];
    let seen = 0;
    while (stack.length > 0) {
      const dir = stack.pop()!;
      if (protectedFolder(dir)) files.add(`${base}/${dir}`);
      let names: fs.Dirent[];
      try {
        names = fs.readdirSync(`${base}/${dir}`, { withFileTypes: true });
      } catch (error) {
        if (cannotVouch(`${base}/${dir}`, error)) return false;
        continue;
      }
      for (const entry of names) {
        if ((seen += 1) > MAX_FOLDER_WALK) return false;
        const inner = `${dir}/${entry.name}`;
        if (neverScanned(inner)) continue;
        if (entry.isDirectory()) stack.push(inner);
        else if (matches(inner, entry.isSymbolicLink())) files.add(`${base}/${inner}`);
      }
    }
  }
  return true;
}

/**
 * Keyed by what is searched for, not by the skipped folders: those change
 * whenever a denied folder appears, and a new key would mean a new scan and a
 * thread reload each time.
 */
function backgroundKey(base: string, globs: readonly string[]): string {
  return `${base}\0${globs.filter((glob) => !glob.startsWith('!')).join('\0')}`;
}

/**
 * A background base's last usable result, kept current by its watch, starting
 * a fresh scan when the last one began at least {@link BACKGROUND_SCAN_EVERY_MS}
 * ago. `null` until a scan has finished, and whenever the result can't be
 * vouched for: its watch failed, lost track or saw more changes than it may
 * hold, a changed folder was too big to look through, the result is older than
 * {@link BACKGROUND_RESULT_MAX_AGE_MS}, or it skipped a folder this render does
 * not deny whole.
 *
 * @param base - A literal base folder that exists.
 * @param patterns - What the base's deep keys match.
 * @param globs - The base's `rg` globs ({@link globsFor}).
 * @param scanner - How to scan and watch.
 * @param now - The clock.
 */
export function backgroundFiles(
  base: string,
  patterns: readonly DeepPattern[],
  globs: readonly string[],
  scanner: DeepGlobScanner,
  now: () => number
): string[] | null {
  const key = backgroundKey(base, globs);
  const skipping = globs.filter((glob) => glob.startsWith('!'));
  const scan = background.get(key) ?? {
    changed: new Set<string>(),
    young: new Map<string, number>(),
    generation: 0,
  };
  background.set(key, scan);
  // A watch that may not see into a folder it only just started watching:
  // each changed folder is looked through again until it is old enough.
  const young = () =>
    scanner.missesNewFolders === true ? { folders: scan.young, at: now() } : undefined;
  // First the paths changed since the last render, and the young folders; one
  // that can't be followed loses track, and the watch and a scan start again below.
  if (scan.files !== undefined && (scan.changed.size > 0 || scan.young.size > 0)) {
    const changed = [...scan.changed, ...scan.young.keys()];
    scan.changed.clear();
    if (!applyChanges(scan.files, base, patterns, changed, young())) loseTrack(scan);
    for (const [dir, seen] of scan.young)
      if (now() - seen >= YOUNG_FOLDER_MS) scan.young.delete(dir);
  }
  if (scan.watch === undefined) {
    // Watch first, then scan: nothing that changes in between is missed.
    loseTrack(scan);
    const watch = scanner.watch(base, {
      change: (name) => noteChange(scan, name),
      fail: () => loseTrack(scan),
    });
    if (watch === null) return null;
    scan.watch = watch;
    scan.startedAt = undefined;
  }
  // A result that skipped a folder this render no longer denies whole never
  // looked inside it, so it can't vouch for that folder: scan again now.
  const covers = (scan.skipped ?? []).every((glob) => skipping.includes(glob));
  const due =
    !covers || scan.startedAt === undefined || now() - scan.startedAt >= BACKGROUND_SCAN_EVERY_MS;
  if (scan.running === undefined && due) {
    const generation = scan.generation;
    const sinceStart = new Set<string>();
    scan.startedAt = now();
    scan.sinceStart = sinceStart;
    scan.running = scanner
      .filesLater(base, globs)
      .then((files) => {
        if (files === null || scan.generation !== generation) return;
        const next = new Set(files);
        if (!applyChanges(next, base, patterns, sinceStart, young())) return loseTrack(scan);
        scan.files = next;
        scan.skipped = skipping;
        scan.finishedAt = now();
        scan.changed.clear();
      })
      .catch(() => undefined)
      .finally(() => {
        scan.running = undefined;
        if (scan.sinceStart === sinceStart) scan.sinceStart = undefined;
      });
  }
  const fresh =
    scan.finishedAt !== undefined && now() - scan.finishedAt <= BACKGROUND_RESULT_MAX_AGE_MS;
  return fresh && covers && scan.files !== undefined ? [...scan.files] : null;
}

/**
 * The background scan in flight for a base and its globs, or `undefined` when
 * none is running.
 *
 * @param base - A literal base folder.
 * @param globs - The base's `rg` globs ({@link globsFor}).
 */
export function runningBackgroundScan(
  base: string,
  globs: readonly string[]
): Promise<void> | undefined {
  return background.get(backgroundKey(base, globs))?.running;
}

/**
 * Wait for the background scans and tracked-file lookups in flight, of one
 * base or of all.
 *
 * @param base - Only this base's; omitted, every one.
 * @internal Exported for tests.
 */
export async function settleBackgroundScans(base?: string): Promise<void> {
  const prefix = base === undefined ? undefined : `${base}\0`;
  await Promise.all([
    ...[...background.entries()]
      .filter(([key]) => prefix === undefined || key.startsWith(prefix))
      .map(([, scan]) => scan.running),
    settleTrackedLookups(base),
  ]);
}

/**
 * Forget every background result, watch and tracked-file answer, so each test
 * starts cold.
 *
 * @internal Exported for tests.
 */
export function resetBackgroundScans(): void {
  for (const scan of background.values()) scan.watch?.close();
  background.clear();
  resetTrackedLookups();
}
