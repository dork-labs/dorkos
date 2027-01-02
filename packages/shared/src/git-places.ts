/**
 * Where git could read settings from for one folder, found from the
 * filesystem alone: no git process runs. The safe git runner audits these
 * places, and the Codex file policy keeps them read-only.
 *
 * @module shared/git-places
 */
import fs from 'node:fs';
import path from 'node:path';

/** Where git could read settings from for one folder (see {@link findGitPlaces}). */
export interface GitPlaces {
  /** The folder, and every folder above it that holds a `.git`. */
  folders: string[];
  /** Every git folder: `.git` folders, the git folders `.git` files name, and the `commondir` of each. */
  gitDirs: string[];
  /**
   * Every linked worktree of each repository found. A repository's worktrees
   * share its one settings file, so whoever can write one can change what git
   * reads in all of them.
   */
  worktrees: string[];
}

/** A `.git` or `commondir` file git can't follow, so git reads no repository through it. */
export interface BrokenGitPointer {
  /** The file. */
  file: string;
  /** The folder it names that is not there, or `null` when it names none. */
  missing: string | null;
}

/** How {@link findGitPlaces} treats a `.git` or `commondir` file it can't follow. */
export interface FindGitPlacesOptions {
  /**
   * Collect each such file here and keep looking, instead of answering `null`.
   * Its folder stays in {@link GitPlaces.folders}. For a caller that only keeps
   * git's files safe: git stops at that file and reads no repository through it.
   */
  brokenPointers?: BrokenGitPointer[];
}

/**
 * Every place git could read settings from for `dir`, from the filesystem
 * alone: the folder, each folder above it holding a `.git` (from both its
 * spelled and its real path, since git climbs past a `.git` that is not a real
 * repository), the git folder each `.git` file names, the `commondir` any git
 * folder names, and each repository's linked worktrees. `null` inside a git
 * folder, or when a `.git` or `commondir` file cannot be followed and
 * `options.brokenPointers` is not given.
 *
 * @param dir - The folder git would run in.
 * @param options - Where to collect the files that can't be followed.
 */
export function findGitPlaces(dir: string, options: FindGitPlacesOptions = {}): GitPlaces | null {
  const resolved = path.resolve(dir);
  const folders = new Set([resolved]);
  const gitDirs = new Set<string>();
  const commonDirs = new Set<string>();
  /** Keep the shared folder found, or the file that leads nowhere. False when that ends the search. */
  const keep = (file: string, common: string | { missing: string | null }): boolean => {
    if (typeof common === 'string') {
      gitDirs.add(common);
      commonDirs.add(common);
      return true;
    }
    options.brokenPointers?.push({ file, missing: common.missing });
    return options.brokenPointers !== undefined;
  };
  for (const start of new Set([resolved, exactName(nativeRealPath(resolved))])) {
    // Inside a git folder itself, git reads that folder as a repository of its
    // own (`.git/modules/x`, `.git/worktrees/x`). DorkOS never needs to.
    if (start.split(path.sep).includes('.git')) return null;
    folders.add(start);
    for (let current = start; ; current = path.dirname(current)) {
      // A folder shaped like a git folder is one git may read as a repository.
      if (looksLikeGitDir(current)) {
        if (!keep(path.join(current, 'commondir'), addGitDir(current, gitDirs))) return null;
      }
      const dotGit = path.join(current, '.git');
      const stat = fs.lstatSync(dotGit, { throwIfNoEntry: false });
      if (stat) {
        folders.add(current);
        const found = stat.isDirectory()
          ? keep(path.join(dotGit, 'commondir'), addGitDir(dotGit, gitDirs))
          : keep(dotGit, addPointer(current, dotGit, gitDirs));
        if (!found) return null;
      }
      if (path.dirname(current) === current) break;
    }
  }
  const worktrees = new Set<string>();
  for (const common of commonDirs) addLinkedWorktrees(common, worktrees);
  return { folders: [...folders], gitDirs: [...gitDirs], worktrees: [...worktrees] };
}

/**
 * Add the git folder a `.git` file names, and answer the repository's shared
 * folder (its `commondir`); otherwise the folder it names that is not there
 * (`null` if it names none). Read exactly as git reads it: `gitdir: ` (one
 * space) at the very start, then the path up to the line ends stripped from
 * the end, with no other trimming, so the audit reads the same folder git does.
 * A `.git` that is a link to a folder names none, but the folders it leads to are added.
 */
function addPointer(
  top: string,
  dotGit: string,
  gitDirs: Set<string>
): string | { missing: string | null } {
  if (isDirectory(dotGit)) {
    const shared = addGitDir(exactName(fs.realpathSync.native(dotGit)), gitDirs);
    if (typeof shared !== 'string') return shared;
    gitDirs.add(shared);
    return { missing: null };
  }
  const text = readGitFile(dotGit);
  if (text === null || !text.startsWith('gitdir: ')) return { missing: null };
  const gitDir = followGitPath(top, text.slice('gitdir: '.length));
  return typeof gitDir === 'string' ? addGitDir(gitDir, gitDirs) : gitDir;
}

/**
 * Add a git folder, and answer its repository's shared folder: the one its
 * `commondir` file names, or itself when it has none, as an ordinary
 * repository's and a submodule's do. Otherwise the folder named that is not
 * there. Throws when the file is there and can't be read.
 */
function addGitDir(gitDir: string, gitDirs: Set<string>): string | { missing: string } {
  gitDirs.add(gitDir);
  const file = path.join(gitDir, 'commondir');
  const isThere = () => fs.lstatSync(file, { throwIfNoEntry: false }) !== undefined;
  if (!isThere()) return gitDir;
  const common = readGitFile(file);
  if (common === null) {
    // Gone since the check above, like one that never was.
    if (!isThere()) return gitDir;
    throw new Error(`${file} can't be read.`);
  }
  return followGitPath(gitDir, common);
}

/**
 * A path or name as given. Throws when it may not be the one on disk: git ends a name at a NUL, and
 * a byte that is not UTF-8 reads as U+FFFD.
 */
function exactName(name: string): string {
  if (/[\0\uFFFD]/.test(name)) throw new Error("A git folder's path can't be read exactly.");
  return name;
}

/**
 * The folder a path in one of git's pointer files leads to, found as the disk finds it: each link
 * is followed before a `..` after it. Otherwise what is not there: the folder named, or the first
 * part of the way to it when the rest climbs.
 *
 * @param base - The folder a relative path starts from.
 * @param written - The path as the file gives it.
 * @throws When where it leads can't be told: a name this can't read exactly, or a failed lookup.
 */
export function followGitPath(base: string, written: string): string | { missing: string } {
  exactName(written);
  const full = path.isAbsolute(written) ? written : `${path.resolve(base)}${path.sep}${written}`;
  let real: string;
  try {
    real = fs.realpathSync.native(full);
  } catch (error) {
    if (!isAbsent(error)) throw error;
    return { missing: firstMissing(full) };
  }
  // A link on the way may lead to a name the pointer file doesn't show.
  exactName(real);
  return isDirectory(real) ? real : { missing: real };
}

/** Whether a failed lookup only means that nothing is there. */
function isAbsent(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

/** The most steps {@link firstMissing} takes, links included. */
const MAX_STEPS = 10_000;

/** What is not there on the way to `full`, links followed. Throws when it can't be told. */
function firstMissing(full: string): string {
  const { root } = path.parse(full);
  const parts = (text: string) => text.split(path.sep === '\\' ? /[\\/]/ : '/').filter(Boolean);
  let rest = parts(full.slice(root.length));
  let at = root;
  for (let step = 0; rest.length > 0 && step < MAX_STEPS; step += 1) {
    const part = rest.shift()!;
    if (part === '..') at = path.dirname(at);
    if (part === '..' || part === '.') continue;
    const next = path.join(at, part);
    const stat = fs.lstatSync(next, { throwIfNoEntry: false });
    if (stat?.isSymbolicLink()) {
      const target = exactName(fs.readlinkSync(next));
      if (path.isAbsolute(target)) at = path.parse(target).root;
      rest = [...parts(target.slice(path.parse(target).root.length)), ...rest];
    } else if (stat?.isDirectory()) {
      at = next;
    } else if (!rest.includes('..')) {
      return path.join(next, ...rest);
    } else if (stat === undefined) {
      return next;
    } else {
      // Systems differ on a `..` after a file.
      break;
    }
  }
  throw new Error(`Where ${full} leads can't be told.`);
}

/**
 * A file's text with trailing line ends stripped, as git reads its pointer
 * files; `null` if unreadable or not a regular file. Opened without waiting,
 * since a plain read of a pipe never returns.
 *
 * @param file - A pointer file such as `.git`, `commondir` or `gitdir`.
 */
export function readGitFile(file: string): string | null {
  let fd: number | undefined;
  try {
    // Windows has no O_NONBLOCK, and no pipes in its file system either.
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0));
    if (!fs.fstatSync(fd).isFile()) return null;
    return fs.readFileSync(fd, 'utf8').replace(/[\r\n]+$/, '');
  } catch {
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function isDirectory(dir: string): boolean {
  return fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory() ?? false;
}

/**
 * Whether a folder has the shape git accepts as a git folder: `HEAD`, with `objects` and `refs`
 * beside it or in the folder its `commondir` file names.
 */
function looksLikeGitDir(dir: string): boolean {
  // git takes a link for either file, even one that leads nowhere yet.
  const has = (name: string) =>
    fs.lstatSync(path.join(dir, name), { throwIfNoEntry: false }) !== undefined;
  if (!has('HEAD')) return false;
  return (
    has('commondir') ||
    (isDirectory(path.join(dir, 'objects')) && isDirectory(path.join(dir, 'refs')))
  );
}

/**
 * Add the folder of every linked worktree a repository lists: each
 * `<common>/worktrees/<name>/gitdir` names that worktree's `.git` file. An
 * entry that cannot be read is one git cannot use either.
 */
function addLinkedWorktrees(common: string, worktrees: Set<string>): void {
  const admin = path.join(common, 'worktrees');
  let names: string[];
  try {
    names = fs.readdirSync(admin);
  } catch {
    return;
  }
  for (const name of names) {
    // No gitdir file: a half-made or pruned entry, which git cannot use either.
    const dotGit = readGitFile(path.join(admin, name, 'gitdir'));
    if (dotGit) worktrees.add(path.dirname(path.resolve(admin, name, dotGit)));
  }
}

/**
 * A folder's real path, or the folder as given when it can't be resolved.
 *
 * @param dir - The folder.
 */
export function nativeRealPath(dir: string): string {
  try {
    return fs.realpathSync.native(dir);
  } catch {
    return dir;
  }
}
