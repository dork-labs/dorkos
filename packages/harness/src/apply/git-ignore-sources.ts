/**
 * The two files of ignore rules git reads besides `.gitignore` (DOR-2063).
 *
 * - `info/exclude`, the checkout's own untracked list. Linked worktrees share
 *   one, in the repository's common git folder.
 * - The personal file `core.excludesFile` names, or git's default for it,
 *   `$XDG_CONFIG_HOME/git/ignore` (`~/.config/git/ignore`).
 *
 * The first is found from the filesystem. The second needs git itself, because
 * a person's setting can come from several config files. When the answer can't be
 * known, no personal file is reported: a wrong guess could call a path ignored
 * that git tracks, and the person would never be warned.
 *
 * One limit: git is not told which repository is asking, so a CONDITIONAL
 * include (`includeIf`) in the person's global settings counts as not matching.
 *
 * @module apply/git-ignore-sources
 */
import { execFileSync } from 'node:child_process';
import { closeSync, constants, fstatSync, openSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, parse, resolve } from 'node:path';
import { minimalGitEnv } from '@dorkos/shared/safe-git';

/** How long git may take to answer one settings question. */
const GIT_CONFIG_TIMEOUT_MS = 5_000;

/** Git's exit code for "that setting is not set anywhere". */
const SETTING_UNSET = 1;

/** Far past any real ignore or settings file, and small enough to read at once. */
const MAX_FILE_BYTES = 5 * 1024 * 1024;

/**
 * Variables that point git at another repository than the folder it runs in.
 * Git sets them for its hooks, and a sync may be started from one.
 */
const REPOSITORY_VARIABLES = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR'] as const;

/** The git folders behind one checkout. */
interface GitDirs {
  /** This checkout's own; a linked worktree has one to itself. */
  own: string;
  /** The one all of a repository's worktrees share, where `info/` lives. */
  common: string;
}

/**
 * The files that hold ignore rules for a whole checkout besides its
 * `.gitignore`s, weakest first: the personal file, then `info/exclude`. Either
 * may not exist.
 *
 * @param checkoutRoot - absolute path to the git checkout root.
 * @returns absolute paths.
 */
export function gitIgnoreSources(checkoutRoot: string): string[] {
  const dirs = gitDirs(checkoutRoot);
  return [
    personalExcludesFile(checkoutRoot, dirs),
    dirs === undefined ? undefined : join(dirs.common, 'info', 'exclude'),
  ].filter((file) => file !== undefined);
}

/**
 * A text file's contents, or `undefined` when it is missing, unreadable, too big
 * or not a real file.
 *
 * The checkout may be one an agent can write, and the server reads it at boot. A
 * pipe planted under one of these names would hold a plain read open for good,
 * so the file is opened without waiting and judged before it is read.
 *
 * @param file - absolute path to the file.
 */
export function readRegularFile(file: string): string | undefined {
  let fd: number | undefined;
  try {
    // Windows has no O_NONBLOCK, and no pipes in its file system either.
    fd = openSync(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
    const stats = fstatSync(fd);
    if (!stats.isFile() || stats.size > MAX_FILE_BYTES) return undefined;
    return readFileSync(fd, 'utf8');
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/**
 * Find a checkout's git folders.
 *
 * `.git` is the folder in an ordinary checkout. In a linked worktree or a
 * submodule it is a file naming the real one, and a linked worktree's names the
 * shared folder in turn through `commondir`.
 */
function gitDirs(checkoutRoot: string): GitDirs | undefined {
  const dotGit = join(checkoutRoot, '.git');
  let own = dotGit;
  if (!statSync(dotGit, { throwIfNoEntry: false })?.isDirectory()) {
    const pointer = readPointer(dotGit);
    if (pointer === undefined || !pointer.startsWith('gitdir: ')) return undefined;
    own = resolve(checkoutRoot, pointer.slice('gitdir: '.length));
  }
  const common = readPointer(join(own, 'commondir'));
  return { own, common: common === undefined ? own : resolve(own, common) };
}

/** One of git's one-line pointer files, or `undefined` when it can't be read. */
function readPointer(file: string): string | undefined {
  return readRegularFile(file)?.replace(/[\r\n]+$/, '');
}

/** What the setting can't be known to be: git is missing or slow, or a file is broken. */
const UNKNOWN = Symbol('unknown');

/** The setting's value, `undefined` when it is not set, or {@link UNKNOWN}. */
type Setting = string | undefined | typeof UNKNOWN;

/** The person's own ignore file, or `undefined` when git names none. */
function personalExcludesFile(checkoutRoot: string, dirs: GitDirs | undefined): string | undefined {
  // The repository's own settings beat the person's, as in git.
  const setting = (dirs && repositorySetting(dirs)) ?? personalSetting();
  if (setting === UNKNOWN) return undefined;
  // Set to nothing is how a person turns the default off.
  if (setting !== undefined) return setting === '' ? undefined : resolve(checkoutRoot, setting);
  // eslint-disable-next-line no-restricted-syntax -- git's own variable, read the way git reads it; not DorkOS configuration.
  return join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'git', 'ignore');
}

/**
 * What the repository's own settings files say, the worktree's before the shared
 * one. Hardly any repository sets it, so git is only asked about a file that
 * mentions it. An include is never followed: a file that has one is unknown.
 */
function repositorySetting({ own, common }: GitDirs): Setting {
  const shared = join(common, 'config');
  const files = [shared];
  // Git reads `config.worktree` only when the shared file turns that on.
  if (/worktreeconfig/i.test(readRegularFile(shared) ?? '')) {
    const on = askGit('extensions.worktreeConfig', 'bool', inFile(shared), minimalGitEnv());
    if (on === UNKNOWN) return UNKNOWN;
    if (on === 'true') files.unshift(join(own, 'config.worktree'));
  }
  for (const file of files) {
    const text = readRegularFile(file) ?? '';
    // Anywhere on a line: git allows `[core][include]`.
    if (/\[\s*include/i.test(text)) return UNKNOWN;
    if (!/excludesfile/i.test(text)) continue;
    const setting = askGit('core.excludesFile', 'path', inFile(file), minimalGitEnv());
    if (setting !== undefined) return setting;
  }
  return undefined;
}

/** The arguments that make git read one settings file and nothing it includes. */
function inFile(file: string): readonly string[] {
  return ['--file', file, '--no-includes'];
}

/** What the person's and the computer's settings say. */
function personalSetting(): Setting {
  // eslint-disable-next-line no-restricted-syntax -- git finds the person's settings through its own variables; none of this is DorkOS configuration.
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const name of REPOSITORY_VARIABLES) delete env[name];
  return askGit('core.excludesFile', 'path', [], env);
}

/**
 * Ask git for one setting. It runs from the file system root, never
 * inside the checkout, so it reads only the settings files it is pointed at.
 */
function askGit(
  key: string,
  type: 'bool' | 'path',
  scope: readonly string[],
  env: NodeJS.ProcessEnv
): Setting {
  try {
    return execFileSync('git', ['config', ...scope, `--type=${type}`, '--get', key], {
      cwd: parse(process.cwd()).root,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: GIT_CONFIG_TIMEOUT_MS,
      windowsHide: true,
    }).replace(/\r?\n$/, '');
  } catch (err) {
    return (err as { status?: number | null }).status === SETTING_UNSET ? undefined : UNKNOWN;
  }
}
