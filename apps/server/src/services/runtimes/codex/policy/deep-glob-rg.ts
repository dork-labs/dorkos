/**
 * How the macOS and Linux profiles find the files its deep deny globs match (DOR-4358):
 * Codex's own vendored `rg`, run with no shell and fixed flags, and a
 * recursive folder watch that keeps a background base's last result current
 * between its scans. The base and globs come from DorkOS's own protected list,
 * never from anything an agent sends.
 *
 * `rg` never follows a symlink (no `-L`), and its `--null` output is split on
 * NUL, so a newline in a name can't split one path into two. `rg` lists no
 * links or empty folders. Linux uses `find` to include both kinds of match.
 * The Linux profile names each link by its real path.
 *
 * @module services/runtimes/codex/policy/deep-glob-rg
 */
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { childEnvironment } from '../../shared/runtime-environment-config.js';
import { resolveCodexVendoredBinary } from '../check-dependencies.js';
import { trackedUnchangedNpmrc } from './tracked-npmrc.js';

/**
 * What a folder watch reports.
 *
 * @internal Exported for testing.
 */
export interface DeepGlobWatchListener {
  /**
   * Something under the base changed.
   *
   * @param name - The changed path relative to the base, or `null` when the
   *   watch could not say which (the base's result can't be vouched for).
   */
  change(name: string | null): void;
  /** The watch stopped working; the base's result can't be vouched for. */
  fail(): void;
}

/** How the macOS profile finds files; tests pass their own. */
export interface DeepGlobScanner {
  /**
   * Every file under `base` matching one of `globs`, as absolute paths, or
   * `null` when the scan could not finish. Runs on the turn's path.
   *
   * @param base - An existing folder.
   * @param globs - `rg` globs relative to `base`, `!`-prefixed ones excluding.
   */
  files(base: string, globs: readonly string[]): string[] | null;
  /**
   * The same scan, off the turn's path.
   *
   * @param base - An existing folder.
   * @param globs - `rg` globs relative to `base`, `!`-prefixed ones excluding.
   */
  filesLater(base: string, globs: readonly string[]): Promise<string[] | null>;
  /**
   * The `.npmrc` files git tracks under `base` whose bytes match the tracked
   * copy, as absolute paths. Empty when `base` is not in a repository. The
   * production scanner reads only git's index, off the turn's path, and checks
   * the bytes at render time (`tracked-npmrc.ts`); a render before the first
   * index read denies every `.npmrc`.
   *
   * @param base - An existing folder.
   */
  trackedNpmrc(base: string): ReadonlySet<string>;
  /**
   * Watch everything under `base`, so a file that appears between two
   * background scans is named at the next render. `null` when no watch could
   * start; the base then keeps its globs.
   *
   * @param base - An existing folder.
   * @param listener - What to tell about each change.
   */
  watch(base: string, listener: DeepGlobWatchListener): { close(): void } | null;
  /**
   * Whether the watch may not see into a folder it only just started watching,
   * so each changed folder is looked through again for a while.
   */
  readonly missesNewFolders?: boolean;
}

/** How long a working folder's scan may take; it runs on the turn's path. */
const WORKING_SCAN_TIMEOUT_MS = 5_000;
/** How long a background scan may take before its base keeps its globs. */
const BACKGROUND_SCAN_TIMEOUT_MS = 180_000;
/**
 * Threads a background scan may use. Nothing waits on it, and an unbounded
 * `rg` takes every core of a machine that is already running agents.
 */
const BACKGROUND_SCAN_THREADS = 2;
/** The most scan output read; a base with more keeps its globs. */
const SCAN_MAX_BUFFER = 16 << 20;
/** An `rg` error line for a folder the server itself may not read. */
const UNREADABLE_LINE = /: (Permission denied|Operation not permitted) \(os error (1|13)\)$/;
/**
 * An `rg` permission error (EACCES) on a path, captured. Its own mode bits can
 * shut the server out of a folder the person owns, and the agent runs as that
 * person and can `chmod` it back open (Security's Must 2 on #3751).
 */
const MODE_BITS_LINE = /^rg: (.*): Permission denied \(os error 13\)$/;

/**
 * The `rg` arguments for one scan. It never follows a symlink (no `-L`).
 *
 * @param base - The folder scanned.
 * @param globs - What to find and what to skip.
 * @param threads - A thread cap, for a scan nothing waits on.
 */
function rgArgs(base: string, globs: readonly string[], threads?: number): string[] {
  const args = ['--no-config', '--files', '--hidden', '--no-ignore', '--null'];
  if (threads !== undefined) args.push('--threads', String(threads));
  for (const glob of globs) args.push('--glob', glob);
  return [...args, '--', base];
}

/**
 * Whether the person owns a path the server was refused by mode bits. Anything
 * that can't be told counts as owned, so its base keeps its globs.
 *
 * @param file - The path `rg` named.
 */
function ownedPath(file: string): boolean {
  try {
    return fs.lstatSync(file).uid === process.getuid?.();
  } catch {
    return true;
  }
}

/**
 * What a finished `rg` run means: its output, or `null` when the scan did not
 * finish. Exit 1 with no errors is "no matches". Exit 2 with only unreadable
 * folders is a finished scan when the agent can't open them either: a privacy
 * block or another owner (EPERM, or EACCES on a path someone else owns). A
 * folder the person owns but has shut by its mode bits is not: the agent can
 * `chmod` it, so its base keeps its globs.
 *
 * @param base - The folder scanned; `rg`'s relative paths resolve against it.
 * @param error - What the failed run reported, or `null` on success.
 * @param stdout - What it printed.
 */
function rgOutcome(
  base: string,
  error: { status?: number | null; code?: unknown; stderr?: string } | null,
  stdout: string
): string | null {
  if (error === null) return stdout;
  const status = typeof error.status === 'number' ? error.status : error.code;
  const stderr = (error.stderr ?? '').split('\n').filter(Boolean);
  if (status === 1 && stderr.length === 0) return '';
  if (status !== 2 || stderr.length === 0) return null;
  if (!stderr.every((line) => UNREADABLE_LINE.test(line))) return null;
  const ownShut = stderr.some((line) => {
    const named = MODE_BITS_LINE.exec(line)?.[1];
    return named !== undefined && ownedPath(path.resolve(base, named));
  });
  return ownShut ? null : stdout;
}

/**
 * Linux also needs the paths that `rg --files` omits. List matching folders
 * even when empty, matching links, and links inside protected folders. Keep
 * the same exclusions and never follow a link during the walk.
 *
 * @param base - The folder scanned.
 * @param globs - The same `rg` globs.
 */
function linuxExtraArgs(base: string, globs: readonly string[]): string[] {
  const tail = (glob: string) => glob.replace(/^\*\*\//, '').replace(/\/\*\*$/, '');
  // `!**/x/**` skips x anywhere; `!x/**` skips the one folder x in the base.
  const skip = globs
    .filter((glob) => glob.startsWith('!'))
    .map((glob) => glob.slice(1))
    .map((glob) => (glob.startsWith('**/') ? `*/${tail(glob)}` : `${base}/${tail(glob)}`));
  const folders = globs
    .filter((glob) => !glob.startsWith('!') && glob.endsWith('/**'))
    .map((glob) => `*/${tail(glob)}`);
  const find = globs
    .filter((glob) => !glob.startsWith('!'))
    .flatMap((glob) =>
      glob.endsWith('/**') ? [`*/${tail(glob)}`, `*/${tail(glob)}/*`] : [`*/${tail(glob)}`]
    );
  const any = (test: string, patterns: string[]) =>
    patterns.flatMap((pattern, at) => [...(at > 0 ? ['-o'] : []), test, pattern]);
  return [
    base,
    ...(skip.length > 0 ? ['(', ...any('-path', skip), ')', '-prune', '-o'] : []),
    '-type',
    'l',
    '(',
    ...any('-path', find),
    ')',
    '-print0',
    ...(folders.length ? ['-o', '-type', 'd', '(', ...any('-path', folders), ')', '-print0'] : []),
  ];
}

/** A `find` error line for a folder the server itself may not read. */
const FIND_UNREADABLE_LINE = /^find: '(.*)': (Permission denied|Operation not permitted)$/;

/**
 * What a finished `find` run means, as `rgOutcome` reads `rg`: its output, or
 * `null` when it did not finish or a folder the person owns was shut to it.
 */
function findOutcome(
  error: { status?: number | null; code?: unknown; stderr?: string } | null,
  stdout: string
): string | null {
  if (error === null) return stdout;
  const status = typeof error.status === 'number' ? error.status : error.code;
  const stderr = (error.stderr ?? '').split('\n').filter(Boolean);
  if (status !== 1 || stderr.length === 0) return null;
  const named = stderr.map((line) => FIND_UNREADABLE_LINE.exec(line)?.[1]);
  if (named.some((file) => file === undefined || ownedPath(file))) return null;
  return stdout;
}

/** Each run's files together, or `null` when either did not finish. */
const together = (rg: string[] | null, extra: string[] | null) =>
  rg === null || extra === null ? null : [...rg, ...extra];

/** `rg --null` output as absolute paths: split on NUL, so a newline in a name can't. */
function outputFiles(base: string, out: string): string[] {
  return out
    .split('\0')
    .filter(Boolean)
    .map((line) => (path.isAbsolute(line) ? line : path.join(base, line)));
}

let vendored: string | null | undefined;

/**
 * The `rg` Codex ships beside its binary, or `null` when it is not installed.
 * Resolved once per process, for the platform it runs on; `null` means the
 * macOS scan has no result. Tests that render as another platform call this
 * first, so the remembered answer is the real platform's.
 *
 * @internal Exported for testing.
 */
export function codexVendoredRg(): string | null {
  if (vendored !== undefined) return vendored;
  try {
    const binary = resolveCodexVendoredBinary();
    const rg = binary && path.join(path.dirname(path.dirname(binary)), 'codex-path', 'rg');
    vendored = rg && fs.existsSync(rg) ? rg : null;
  } catch {
    vendored = null;
  }
  return vendored;
}

/** Run one background scan off the turn's path, read by `outcome`. */
function runLater(
  base: string,
  binary: string,
  args: string[],
  outcome: typeof findOutcome
): Promise<string[] | null> {
  return new Promise((resolve) => {
    const child = execFile(
      binary,
      args,
      {
        cwd: base,
        encoding: 'utf8',
        timeout: BACKGROUND_SCAN_TIMEOUT_MS,
        maxBuffer: SCAN_MAX_BUFFER,
        env: childEnvironment('codex', 'process-inspection'),
      },
      (error, stdout, stderr) => {
        const out = outcome(error === null ? null : { ...error, stderr }, stdout);
        resolve(out === null ? null : outputFiles(base, out));
      }
    );
    // A scan in flight never holds the server, or a test run, open.
    child.unref();
  });
}

/** The production scanner: Codex's vendored `rg`, and a recursive folder watch. */
export const ripgrepScanner: DeepGlobScanner = {
  files(base, globs) {
    const rg = codexVendoredRg();
    if (!rg) return null;
    const run = (binary: string, args: string[], outcome: typeof findOutcome) => {
      try {
        const out = execFileSync(binary, args, {
          cwd: base,
          encoding: 'utf8',
          timeout: WORKING_SCAN_TIMEOUT_MS,
          maxBuffer: SCAN_MAX_BUFFER,
          env: childEnvironment('codex', 'process-inspection'),
        });
        return outputFiles(base, out);
      } catch (error) {
        const failure = error as { status?: number; stdout?: string; stderr?: string };
        const out = outcome(failure, failure.stdout ?? '');
        return out === null ? null : outputFiles(base, out);
      }
    };
    const files = run(rg, rgArgs(base, globs), (error, out) => rgOutcome(base, error, out));
    if (process.platform !== 'linux') return files;
    return together(files, run('find', linuxExtraArgs(base, globs), findOutcome));
  },
  async filesLater(base, globs) {
    const rg = codexVendoredRg();
    if (!rg) return null;
    const [files, extra] = await Promise.all([
      runLater(base, rg, rgArgs(base, globs, BACKGROUND_SCAN_THREADS), (error, out) =>
        rgOutcome(base, error, out)
      ),
      process.platform === 'linux'
        ? runLater(base, 'find', linuxExtraArgs(base, globs), findOutcome)
        : Promise.resolve([]),
    ]);
    return together(files, extra);
  },
  trackedNpmrc: trackedUnchangedNpmrc,
  // Linux watches each folder on its own, and starts on a new one only after
  // it is made, so a file made in it at once can go unseen.
  missesNewFolders: process.platform === 'linux',
  watch(base, listener) {
    try {
      // FSEvents on macOS: one stream for the whole tree, file-level changes.
      // `persistent: false`, so a watch never holds the server, or a test run, open.
      const watcher = fs.watch(base, { recursive: true, persistent: false }, (_event, name) =>
        listener.change(typeof name === 'string' ? name : null)
      );
      watcher.on('error', () => listener.fail());
      return watcher;
    } catch {
      return null;
    }
  },
};
