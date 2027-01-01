/**
 * On macOS, turn each deep deny glob (a base folder, then `**`, then a name)
 * into exact denies for the files that match (DOR-4358).
 *
 * Codex 0.163's Seatbelt profile adds, for every deny key with a wildcard,
 * `(deny file-write-unlink (require-all (vnode-type DIRECTORY) (regex …)))`
 * over the folders that could hold a match. With `**` that is every folder
 * under the base: no folder under the agent's folder or the home folder can be
 * removed or renamed, so `rm -rf`, `npm ci` and a test fixture's teardown all
 * fail with EPERM while removing files still works. An exact deny gets the
 * same guard on its own parent folders only (checked on the binary: moving
 * the parent or a grandparent, renaming the file and hard-linking it are all
 * refused), so every other folder stays free.
 *
 * The profile renders on every turn, so a file that appears is named exactly
 * from the next render on (DOR-4358), and that render writes an Activity line
 * naming it (`secret-file-activity.ts`).
 *
 * The folders the agent works in are scanned on every render (a repo takes
 * well under a second). Every other base (the home, data and account folders)
 * is scanned in the background at most every {@link BACKGROUND_SCAN_EVERY_MS},
 * because a whole-home scan can take ~20 s, and a folder watch keeps that
 * result current: each render first looks at the paths that changed since the
 * last one, so a file that appears there is named at the next render too.
 *
 * Fail closed, always: a base keeps its `**` keys when it can't be read, when
 * its scan errors, times out or hasn't finished, when it holds a folder the
 * person owns but has shut by its mode bits (the agent could open it again with
 * `chmod`), when its last result skipped a folder this render does not deny
 * whole, when its last result is older than {@link BACKGROUND_RESULT_MAX_AGE_MS},
 * when its watch failed, lost track or saw more changes than it may hold,
 * when a changed folder is too big to look through, when a match's path holds
 * a backslash or is too long for a pattern, or when its exact rules would pass {@link MAX_EXACT_RULE_BYTES}
 * (Codex passes the whole Seatbelt profile as one argument, and past the
 * system's 1 MiB argument limit no command starts). Keeping them protects the
 * secrets and only brings the folder lock back for that base.
 *
 * What is never scanned: symlinks (`rg` doesn't follow them), `node_modules`
 * (public package files, which often ship test `*.pem` keys or an `.npmrc`),
 * git's content-addressed objects (whose hex names can match no protected
 * name) and folders the profile already denies whole. A git-tracked,
 * unmodified `.npmrc` stays readable; the home folder's own `~/.npmrc` is an
 * exact deny that never passes here.
 *
 * @module services/runtimes/codex/policy/expand-deep-globs
 */
import path from 'node:path';
import { ripgrepScanner, type DeepGlobScanner } from './deep-glob-rg.js';
import {
  MAX_PATTERN_BYTES,
  codexGlobLiteral,
  longestPatternBytes,
  withoutQuotes,
} from './codex-path-keys.js';
import {
  backgroundFiles,
  deepPatternsByBase,
  globsFor,
  isFolder,
  matchOf,
  within,
  type Access,
  type DeepPattern,
} from './deep-glob-scan.js';

/**
 * About how many bytes of Seatbelt rules the exact keys of one profile may add;
 * past this a base keeps its globs. Measured on the vendored binary: about
 * 840 KB of these rules started, about 1.1 MB failed with "Argument list too
 * long". Codex may write a key twice (as given and through its real path), and
 * the rest of the profile and the environment share the same limit.
 *
 * @internal Exported for testing.
 */
export const MAX_EXACT_RULE_BYTES = 320 * 1024;

/**
 * About how many bytes of Seatbelt rules Codex 0.163 writes for one glob key
 * (codex-rs `build_seatbelt_unreadable_glob_policy`): a read and a write deny on
 * the key, and an unlink deny on each folder above it, up to `/`.
 *
 * @param key - A glob key that names one path.
 * @internal Exported for testing.
 */
export function exactRuleBytes(key: string): number {
  let bytes = 2 * (key.length + 40) + 75;
  for (let at = key.lastIndexOf('/'); at > 0; at = key.lastIndexOf('/', at - 1)) bytes += at + 75;
  return bytes;
}

/** The project file whose tracked copy stays readable (Security, DOR-4358). */
const TRACKED_READABLE_NAME = '.npmrc';

/** What {@link expandDeepGlobs} needs beyond the entries. */
export interface ExpandDeepGlobsOptions {
  /** The platform the profile is rendered for; only `darwin` expands. */
  platform: NodeJS.Platform;
  /** Folders the agent works in: a base inside one is scanned on every render. */
  working: readonly string[];
  /** How to scan; the vendored `rg` by default. */
  scanner?: DeepGlobScanner;
  /** Project settings to keep protected at each base before the first write. */
  projectSettings?: readonly { path: string }[];
  /** The clock; tests pass their own. */
  now?: () => number;
  /**
   * Report scanned matches for each expanded base, excluding absent settings.
   *
   * @param base - The base folder.
   * @param keys - The paths, as written (not as spelled for the profile).
   */
  onExact?: (base: string, keys: ReadonlySet<string>) => void;
}

/**
 * The profile keys that refuse exactly one path, with every refusal stated as
 * a rule of its own: `undefined` when the path can't be spelled.
 *
 * Codex 0.163 renders a plain path key on macOS only as a gap in what the
 * profile allows (codex-rs `build_seatbelt_access_policy`), so whether the
 * file can be unlinked is left to how the system treats an operation nothing
 * allows. A glob key is rendered as `(deny file-read* …)` and
 * `(deny file-write* …)` rules, unlink included, plus an unlink deny on each
 * folder above it (`build_seatbelt_unreadable_glob_policy`). So the path is
 * written as a glob that matches only itself: its glob characters are
 * escaped as `codexGlobLiteral` does (DOR-4542), and the first letter, digit,
 * `.` or `_` of its last name becomes a one-character class, which Seatbelt
 * matches as the character itself. A folder also gets its contents key. A
 * backslash, which Codex reads as an escape, can't be spelled, nor can a path
 * whose pattern would pass {@link MAX_PATTERN_BYTES}.
 *
 * @param literal - An absolute path in Codex's slash spelling.
 * @param folder - Whether the path is a folder refused whole.
 */
export function explicitDenyKeys(literal: string, folder: boolean): string[] | undefined {
  let escaped: string;
  try {
    escaped = codexGlobLiteral(literal);
  } catch {
    return undefined;
  }
  const cut = escaped.lastIndexOf('/') + 1;
  const name = escaped.slice(cut);
  const at = name.search(/[A-Za-z0-9._]/);
  if (at < 0) return undefined;
  const key = `${escaped.slice(0, cut)}${name.slice(0, at)}[${name[at]}]${name.slice(at + 1)}`;
  const keys = folder ? [key, `${key}/**`] : [key];
  const fits = keys
    .flatMap(withoutQuotes)
    .every((spelled) => longestPatternBytes(spelled) <= MAX_PATTERN_BYTES);
  return fits ? keys : undefined;
}

/**
 * The paths a base's matching files name, each with whether it is a folder
 * refused whole, or `null` when one can't be spelled (the base then keeps its
 * globs).
 *
 * @param base - The scanned base folder.
 * @param files - The base's matching files.
 * @param patterns - What the base's deep keys match.
 * @param tracked - Tracked, unchanged `.npmrc` files to leave readable.
 */
function exactKeys(
  base: string,
  files: readonly string[],
  patterns: readonly DeepPattern[],
  tracked: ReadonlySet<string>
): Map<string, string[]> | null {
  const keys = new Map<string, string[]>();
  for (const file of files) {
    const relative = path.relative(base, file).split(path.sep).join('/');
    if (relative.startsWith('..') || path.isAbsolute(relative)) continue;
    for (const pattern of patterns) {
      const match = matchOf(pattern, relative);
      if (match === undefined) continue;
      const literal = `${base}/${match}`;
      if (pattern.tail === TRACKED_READABLE_NAME && tracked.has(literal)) continue;
      const spelled = explicitDenyKeys(literal, pattern.folder);
      if (spelled === undefined) return null;
      keys.set(literal, spelled);
    }
  }
  return keys;
}

function includeProjectSettings(
  settings: readonly { path: string }[],
  base: string,
  patterns: ReadonlyMap<string, DeepPattern>,
  keys: Map<string, string[]>
): boolean {
  for (const { path: name } of settings) {
    const pattern = patterns.get(name);
    if (!pattern) continue;
    const literal = `${base}/${name}`;
    const spelled = explicitDenyKeys(literal, pattern.folder);
    if (!spelled) return false;
    keys.set(literal, spelled);
  }
  return true;
}

/**
 * Replace each deep deny glob with exact denies for the files it matches.
 * Only on macOS; every other platform keeps the profile as it is.
 *
 * @param entries - The rendered profile filesystem entries.
 * @param options - The platform, the working folders, and how to scan.
 */
export function expandDeepGlobs(
  entries: Readonly<Record<string, Access>>,
  options: ExpandDeepGlobsOptions
): Record<string, Access> {
  const result: Record<string, Access> = { ...entries };
  if (options.platform !== 'darwin') return result;
  const scanner = options.scanner ?? ripgrepScanner;
  const now = options.now ?? Date.now;
  let budget = MAX_EXACT_RULE_BYTES;
  for (const [base, byTail] of deepPatternsByBase(entries)) {
    if (!isFolder(base)) continue;
    const patterns = [...byTail.values()];
    const globs = globsFor(base, patterns, entries);
    const working = options.working.some((folder) => within(base, folder));
    const files = working
      ? scanner.files(base, globs)
      : backgroundFiles(base, patterns, globs, scanner, now);
    if (files === null) continue;
    const tracked =
      working && patterns.some((p) => p.tail === TRACKED_READABLE_NAME)
        ? scanner.trackedNpmrc(base)
        : new Set<string>();
    const keys = exactKeys(base, files, patterns, tracked);
    if (keys === null) continue;
    // A project's settings are protected before the first write, even if the
    // folder is empty. Count these rules against the same Seatbelt budget.
    // Only matches from the scan belong in the change notification.
    const observed = new Set(keys.keys());
    if (!includeProjectSettings(options.projectSettings ?? [], base, byTail, keys)) continue;
    let cost = 0;
    for (const spelled of keys.values()) for (const key of spelled) cost += exactRuleBytes(key);
    if (cost > budget) continue;
    budget -= cost;
    for (const pattern of patterns) for (const key of pattern.keys) delete result[key];
    for (const spelled of keys.values()) for (const key of spelled) result[key] = 'deny';
    options.onExact?.(base, observed);
  }
  return result;
}
