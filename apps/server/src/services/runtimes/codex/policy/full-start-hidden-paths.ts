/**
 * A Linux Full start requires every folder above a hidden path to be held in
 * place for the whole turn: each must be a mount point, inside a folder the
 * profile makes read-only, or a folder this user cannot rename. A hidden glob's
 * base counts as such a folder too. A Full start refuses while any is not held.
 * Paths are judged by their real folders, every link resolved, and each link
 * on the way as written must sit in a held folder too. A hidden path that does
 * not exist yet is held only while nothing can be made where it would be, so
 * its nearest existing folder must not be writable, and is judged itself.
 * macOS holds them itself, so this is Linux only.
 *
 * Not covered yet (step 2, holding each folder in place): the level below Full,
 * files a hidden glob finds in subfolders below its base, and files the profile
 * makes read-only rather than hidden.
 *
 * @module services/runtimes/codex/policy/full-start-hidden-paths
 */
import fs from 'node:fs';
import path from 'node:path';
import type { CodexFilesystemValue } from './codex-path-keys.js';

/** Characters that make Codex read part of a key as glob syntax. */
const GLOB_CHARS = /[*?[\]{}]/;

/** The sticky bit: in such a folder only an entry's owner or the folder's may rename it. */
const STICKY = 0o1000;

/**
 * Copy for a Full start that refuses because a folder above a hidden path is not held.
 *
 * @internal Exported for testing.
 */
export const FULL_HIDDEN_PATHS_COPY =
  'Codex can’t keep protected files hidden at Full access here. Choose Ask, then retry.';

/** Refuse Full; never lower the person's chosen permission level. */
export class CodexHiddenPathsUnheldError extends Error {
  constructor(readonly folders: readonly string[]) {
    super(FULL_HIDDEN_PATHS_COPY);
    this.name = 'CodexHiddenPathsUnheldError';
  }
}

/** What the check reads from the host, so a test can describe one. */
export interface FolderHost {
  /** The real path of `file`, every link resolved; `undefined` when it does not exist. */
  realpath(file: string): string | undefined;
  /** The text of `/proc/self/mountinfo`, or an empty string where there is none. */
  mountinfo(): string;
  /** Whether `file` is a symbolic link itself. */
  isLink(file: string): boolean;
  /** This user may rename the entry `child` inside the folder `parent`. */
  mayRename(parent: string, child: string): boolean;
  /** This user may make an entry inside the folder `dir`. */
  mayCreate(dir: string): boolean;
}

/**
 * The real host.
 *
 * @internal Exported for testing.
 */
export const hostFolders: FolderHost = {
  realpath(file) {
    try {
      return fs.realpathSync.native(file);
    } catch {
      return undefined;
    }
  },
  mountinfo() {
    try {
      return fs.readFileSync('/proc/self/mountinfo', 'utf8');
    } catch {
      return '';
    }
  },
  isLink(file) {
    try {
      return fs.lstatSync(file).isSymbolicLink();
    } catch {
      return false;
    }
  },
  mayCreate(dir) {
    try {
      fs.accessSync(dir, fs.constants.W_OK | fs.constants.X_OK);
      return true;
    } catch {
      return false;
    }
  },
  mayRename(parent, child) {
    try {
      fs.accessSync(parent, fs.constants.W_OK | fs.constants.X_OK);
      const folder = fs.statSync(parent);
      if ((folder.mode & STICKY) === 0) return true;
      const uid = process.getuid?.();
      return folder.uid === uid || fs.lstatSync(child).uid === uid;
    } catch {
      return false;
    }
  },
};

/**
 * Every mount point `mountinfo` lists, by path. A folder on its own device
 * that is not listed (a btrfs subvolume) is not a mount point.
 *
 * @param mountinfo - The text of `/proc/self/mountinfo`.
 * @internal Exported for testing.
 */
export function mountPoints(mountinfo: string): Set<string> {
  const points = new Set<string>();
  for (const line of mountinfo.split('\n')) {
    const field = line.split(' ')[4];
    if (field)
      points.add(
        field.replace(/\\([0-7]{3})/g, (_, code: string) => String.fromCharCode(parseInt(code, 8)))
      );
  }
  return points;
}

/** The fixed folder a glob key searches from: the text before its first glob character. */
function globBase(key: string): string {
  const fixed = key.slice(0, key.search(GLOB_CHARS));
  return fixed.slice(0, fixed.lastIndexOf('/')) || '/';
}

/** The real path of `file`'s nearest existing folder, `file` itself included. */
function nearestExisting(file: string, host: FolderHost): string | undefined {
  for (let dir = file; ; dir = path.dirname(dir)) {
    const existing = host.realpath(dir);
    if (existing !== undefined) return existing;
    if (dir === path.dirname(dir)) return undefined;
  }
}

/**
 * Every folder above a hidden path in a Full profile that is not held in place.
 *
 * @param filesystem - The rendered Full profile's `filesystem` table.
 * @param host - What the host holds; the real filesystem by default.
 * @returns The folders not held, sorted; empty when every one is.
 */
export function movableHiddenPathFolders(
  filesystem: Readonly<Record<string, CodexFilesystemValue | 'write'>>,
  host: FolderHost = hostFolders
): string[] {
  const held = mountPoints(host.mountinfo());
  // An exact key Codex mounts when it exists: read-only, writable, or hidden.
  const mounted = new Map<string, boolean>();
  // Each hidden path as written, and whether the walk starts at it or above it.
  const hidden: Array<{ written: string; inclusive: boolean }> = [];
  for (const [key, value] of Object.entries(filesystem)) {
    if (!path.isAbsolute(key)) continue;
    const access = typeof value === 'string' ? value : value['.'];
    const exact = typeof value !== 'string' || !GLOB_CHARS.test(key);
    const real = exact ? host.realpath(key) : undefined;
    if (real !== undefined) mounted.set(real, access === 'write');
    if (access === 'deny')
      hidden.push({ written: path.resolve(exact ? key : globBase(key)), inclusive: !exact });
  }
  const frozen = (dir: string) =>
    [...mounted].some(
      ([mount, writable]) => !writable && (dir === mount || dir.startsWith(mount + path.sep))
    );
  const movable = new Set<string>();
  const unheldIn = (parent: string, child: string) =>
    !frozen(parent) && host.mayRename(parent, child);
  for (const { written, inclusive } of hidden) {
    // Each link as written, the hidden path itself included.
    for (let link = written; link !== path.dirname(link); link = path.dirname(link)) {
      if (!host.isLink(link)) continue;
      const parent = host.realpath(path.dirname(link));
      if (parent !== undefined && unheldIn(parent, link)) movable.add(link);
    }
    const real = host.realpath(written);
    let start: string | undefined;
    if (real !== undefined) start = inclusive ? real : path.dirname(real);
    else {
      start = nearestExisting(written, host);
      // Missing: held only while nothing can be made where it would be.
      if (start !== undefined && !frozen(start) && host.mayCreate(start)) movable.add(start);
    }
    for (let dir = start; dir !== undefined && dir !== path.dirname(dir); dir = path.dirname(dir)) {
      if (movable.has(dir) || mounted.has(dir) || held.has(dir)) continue;
      if (unheldIn(path.dirname(dir), dir)) movable.add(dir);
    }
  }
  return [...movable].sort();
}
