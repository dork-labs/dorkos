/**
 * A content digest of a whole plugin install folder, taken by DorkOS's
 * installer from the STAGED copy, just before it is moved into place (spec
 * `flow-multiproject` §9.1, security reviews of DOR-2527).
 *
 * A project install's record in `{dorkHome}/marketplace/project-installs.json`
 * is what gives a project copy its trusted origin, but a record names only a
 * folder. Anything that can write inside the project — an agent, a `git pull`,
 * a re-clone — can put different code at that same path. An extension's bundle
 * can import any file in its plugin (flow imports `../../../../scripts/*`), so
 * the digest covers the whole install folder, not only the extension's own.
 * Discovery, and the compiler before and after every bundle, grant the origin
 * only while the folder still hashes to what the installer recorded.
 *
 * Covered: every regular file's path, executable bit and bytes, sorted by
 * path. Left out: every `.git`, and DorkOS's own runtime state
 * ({@link isRuntimeStatePath}: the install records, saved data and secrets
 * DorkOS writes after the plugin lands). A symbolic link is covered by the
 * text it points to (DOR-3068), so npm's `node_modules/.bin` links digest like
 * any file and an extension with dependencies can be approved. **A link that
 * points outside the folder, or by an absolute path, means no digest**: a
 * loader follows it (`index.js → /elsewhere/evil.js`) to files the digest
 * never saw. The installer strips links while staging, so an installed
 * plugin's digest never covers one.
 *
 * ## Cost
 *
 * A plugin with its `node_modules` is thousands of files, and a scan digests
 * every known project's copy. So each file's bytes are hashed only when its
 * `(inode, size, mtime, ctime)` changes, and a whole folder's digest is reused
 * while every file's stamp and every directory listing are unchanged: a warm
 * scan only walks and `lstat`s. A write that keeps all four stamps identical
 * would need to reset `ctime`, which only the kernel sets.
 *
 * Discovery also digests global plugins and extensions installed directly
 * (DOR-3068), because a person's yes to one is pinned to its files.
 *
 * @module services/marketplace/lib/install-digest
 */
import { createHash } from 'node:crypto';
import { lstat, readdir, readlink, realpath } from 'node:fs/promises';
import path from 'node:path';
import { isRuntimeStatePath } from './content-hash.js';
import { fileSha256Hex } from './records/tree-scan.js';
import {
  PACKAGE_TEXT_MAX_BYTES,
  readPackageFileBytesWithin,
  TooLargeError,
} from '@dorkos/shared/bounded-read';

/** What {@link installFolderDigest} found. */
export type InstallDigest =
  | { kind: 'digest'; digest: string }
  /** A symbolic link somewhere in the folder, or the folder itself is one. */
  | { kind: 'linked' }
  /** Missing, unreadable, or holding something that is not a file or folder. */
  | { kind: 'unreadable' };

/** Whether a root-relative POSIX path is left out of the digest. */
function isSkipped(posixPath: string): boolean {
  return posixPath.toLowerCase().split('/').includes('.git') || isRuntimeStatePath(posixPath);
}

/** One file the walk found, with the stamp that says whether it changed. */
interface WalkedFile {
  rel: string;
  abs: string;
  executable: boolean;
  stamp: string;
}

/**
 * Whether a link really resolves inside the folder: its target exists, its
 * real path is inside `realRoot`, and it does not land in a part the digest
 * leaves out (`.git`, DorkOS's runtime state), whose bytes no digest covers.
 *
 * @param link - The link's absolute path.
 * @param realRoot - The folder's real path.
 */
async function landsInside(link: string, realRoot: string): Promise<boolean> {
  let real: string;
  try {
    real = await realpath(link);
  } catch {
    return false;
  }
  const rel = path.relative(realRoot, real);
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) return rel === '';
  return !isSkipped(rel.split(path.sep).join('/'));
}

/** One symbolic link the walk found, inside the folder, by its text. */
interface WalkedLink {
  rel: string;
  target: string;
}

/** What one walk found: the files and links, or why there is no digest. */
type Walk = { files: WalkedFile[]; links: WalkedLink[]; listing: string } | 'linked' | 'unreadable';

/**
 * Whether a link's text keeps it inside `root`: relative, and resolving to
 * `root` or below it from the folder that holds it.
 *
 * @param root - The folder being digested.
 * @param linkDir - The folder holding the link.
 * @param target - The link's text.
 */
export function isLinkInside(root: string, linkDir: string, target: string): boolean {
  if (path.isAbsolute(target) || /^[A-Za-z]:/.test(target)) return false;
  const rel = path.relative(path.resolve(root), path.resolve(linkDir, target));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Walk a folder, `lstat`ing every entry and reading no file's bytes.
 *
 * @param root - The folder.
 */
async function walk(root: string): Promise<Walk> {
  let realRoot = '';
  const files: WalkedFile[] = [];
  const links: WalkedLink[] = [];
  const listings: string[] = [];
  const visit = async (rel: string, dir: string): Promise<'linked' | 'unreadable' | null> => {
    const names = (await readdir(dir)).sort();
    listings.push(`${rel}\0${names.join('\0')}`);
    for (const name of names) {
      const childRel = rel === '' ? name : `${rel}/${name}`;
      if (isSkipped(childRel)) continue;
      const abs = path.join(dir, name);
      const stats = await lstat(abs, { bigint: true });
      if (stats.isSymbolicLink()) {
        const target = await readlink(abs);
        if (!isLinkInside(root, dir, target)) return 'linked';
        // The text can look inside while the OS resolves it outside (a link to
        // `.` repeated, then `..` past it): judge where it really lands.
        if (!(await landsInside(abs, realRoot))) return 'linked';
        links.push({ rel: childRel, target });
        continue;
      }
      if (stats.isDirectory()) {
        const found = await visit(childRel, abs);
        if (found) return found;
        continue;
      }
      if (!stats.isFile()) return 'unreadable';
      files.push({
        rel: childRel,
        abs,
        executable: (Number(stats.mode) & 0o111) !== 0,
        stamp: `${stats.ino}:${stats.size}:${stats.mtimeNs}:${stats.ctimeNs}:${stats.mode}`,
      });
    }
    return null;
  };
  try {
    const rootStats = await lstat(root);
    if (rootStats.isSymbolicLink()) return 'linked';
    if (!rootStats.isDirectory()) return 'unreadable';
    realRoot = await realpath(root);
    const found = await visit('', root);
    if (found) return found;
  } catch {
    return 'unreadable';
  }
  files.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  links.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  return { files, links, listing: listings.join('\n') };
}

/** What the digest covers in one folder, read by the digest's own walk. */
export interface CoveredTree {
  /** Every regular file, sorted by root-relative POSIX path. */
  files: ReadonlyArray<{ rel: string; abs: string; executable: boolean }>;
  /** Every symbolic link, by the text it points to, sorted. */
  links: ReadonlyArray<{ rel: string; target: string }>;
}

/**
 * The entries a folder's digest is taken over, walked exactly as
 * {@link installFolderDigest} walks it (same skips, same link rules), so a
 * comparison covers exactly what the digest covers. Folder listings are not
 * among them: they only key the cache. Reads no file's bytes.
 *
 * @param root - The folder.
 * @returns The entries, or null when the folder has no digest.
 */
export async function coveredTreeOf(root: string): Promise<CoveredTree | null> {
  const walked = await walk(root);
  if (walked === 'linked' || walked === 'unreadable') return null;
  return {
    files: walked.files.map(({ rel, abs, executable }) => ({ rel, abs, executable })),
    links: walked.links,
  };
}

/** Each file's content hash, by absolute path, with the stamp it was taken at. */
const fileHashes = new Map<string, { stamp: string; hex: string }>();

/** Each folder's last digest, with the stamp of the whole walk it was taken at. */
const folderDigests = new Map<string, { stamp: string; digest: string }>();

/**
 * Digest a plugin install folder, reusing earlier work for anything unchanged.
 *
 * @param root - The install folder (staged or landed).
 */
export async function installFolderDigest(root: string): Promise<InstallDigest> {
  const walked = await walk(root);
  if (walked === 'linked') return { kind: 'linked' };
  if (walked === 'unreadable') return { kind: 'unreadable' };
  const key = path.resolve(root);
  const folderStamp = createHash('sha256')
    .update(walked.listing)
    .update(walked.files.map((f) => `${f.rel}\0${f.stamp}`).join('\n'))
    .update(walked.links.map((l) => `${l.rel}\0L\0${l.target}`).join('\n'))
    .digest('hex');
  const cached = folderDigests.get(key);
  if (cached?.stamp === folderStamp) return { kind: 'digest', digest: cached.digest };

  const digest = await digestFiles(walked);
  if (digest === null) return { kind: 'unreadable' };
  folderDigests.set(key, { stamp: folderStamp, digest });
  // Forget files this folder no longer holds, so the cache tracks what exists.
  const present = new Set(walked.files.map((f) => f.abs));
  const prefix = `${key}${path.sep}`;
  for (const abs of fileHashes.keys()) {
    if (abs.startsWith(prefix) && !present.has(abs)) fileHashes.delete(abs);
  }
  return { kind: 'digest', digest };
}

/**
 * Take bounded text from the same bytes whose hashes contribute to the expected
 * folder digest. A replaced, read-twice command can never inherit a different
 * file's hash. Oversized commands stay part of the digest and out of the result.
 */
export async function readVerifiedInstallText(
  root: string,
  expectedDigest: string,
  include: (relativePath: string) => boolean
): Promise<ReadonlyMap<string, string> | null> {
  const walked = await walk(root);
  if (typeof walked === 'string') return null;
  const captured = new Map<string, string>();
  const digest = await digestFiles(walked, async ({ rel }) => {
    if (!include(rel)) return undefined;
    try {
      const bytes = await readPackageFileBytesWithin(
        root,
        rel,
        PACKAGE_TEXT_MAX_BYTES,
        'The package file'
      );
      const hex = createHash('sha256').update(bytes).digest('hex');
      captured.set(rel, bytes.toString('utf8'));
      return hex;
    } catch (error) {
      if (error instanceof TooLargeError) return undefined;
      throw error;
    }
  });
  return digest === expectedDigest ? captured : null;
}

async function digestFiles(
  walked: Exclude<Walk, string>,
  capture?: (file: WalkedFile) => Promise<string | undefined>
): Promise<string | null> {
  const outer = createHash('sha256');
  try {
    for (const file of walked.files) {
      let hex = capture ? await capture(file) : undefined;
      if (hex === undefined) {
        const known = fileHashes.get(file.abs);
        hex = known?.stamp === file.stamp ? known.hex : await fileSha256Hex(file.abs);
        fileHashes.set(file.abs, { stamp: file.stamp, hex });
      }
      outer.update(`F\0${file.rel}\0${file.executable ? 'x' : '-'}\0${hex}\n`, 'utf8');
    }
    // After every file, so a folder with no links digests exactly as before.
    for (const link of walked.links) outer.update(`L\0${link.rel}\0${link.target}\n`, 'utf8');
    return `sha256:${outer.digest('hex')}`;
  } catch {
    return null;
  }
}

/**
 * Drop everything cached for a folder, for one that is about to disappear or
 * move (a snapshot's temporary copy).
 *
 * @param root - The folder.
 */
export function forgetFolderDigest(root: string): void {
  const key = path.resolve(root);
  folderDigests.delete(key);
  const prefix = `${key}${path.sep}`;
  for (const abs of fileHashes.keys()) if (abs.startsWith(prefix)) fileHashes.delete(abs);
}
