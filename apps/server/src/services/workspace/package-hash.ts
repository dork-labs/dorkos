/**
 * A deterministic content hash of a package as it arrived through DorkOS's
 * install and update channel (DOR-2306).
 *
 * A person's approval of a global package is an approval of the code that
 * arrived from its source, not only of the list of commands it declares:
 * `hooks.json` naming `${CLAUDE_PLUGIN_ROOT}/hooks/fmt.sh` says nothing about
 * what `fmt.sh` does. So the preview hashes the staged package, the installer
 * records the same hash of the same staged package (taken before the npm step)
 * in its install metadata, and an approval binds that hash.
 *
 * ## The threat boundary
 *
 * The hash is taken at the install EVENT, never re-taken from the live folder.
 * It binds what arrives through the channel (code fetched from a source). It
 * does not police a local process editing files on disk: anything running as
 * the person, an agent's shell included, can already write
 * `~/.claude/settings.json` hooks or any script directly, so re-hashing the
 * install folder would buy no real boundary and cost speed and churn.
 *
 * ## What the hash covers
 *
 * Every regular file: its path, whether it is executable, and a SHA-256 of its
 * bytes, sorted by path. It leaves out:
 *
 * - DorkOS's runtime state ({@link RUNTIME_STATE_PATHS}): settings, secrets and
 *   install records, written after the package lands. A package may not SHIP
 *   any of them: the installer refuses one that does
 *   ({@link assertShipsNoRuntimeState}), so nothing unhashed can arrive in them,
 *   and a shipped install record can never stand in for the one the installer
 *   writes.
 * - The root `.npmrc`, every `.git` and symbolic links, which the install
 *   strips before anything lands.
 *
 * A shipped `node_modules` and lockfile ARE covered: npm obeys both. What npm
 * then fetches for the hashed `package.json` and lockfile (with
 * `--ignore-scripts`) is the declared-dependency residual the install preview
 * states.
 *
 * Anything that is neither a file, a directory nor a link makes the tree
 * unhashable ({@link TreeUnhashableError}).
 *
 * Files a person keeps in an install root (DOR-2245's carried-over and
 * `userEditable` files) never enter it: the hash is of the staged package,
 * which has none. DOR-2197's pinned-tree check can reuse {@link hashTree}.
 *
 * Computer side (C23b part 2b, Security's ruling): the hash reads a package's
 * files on this computer's disk, which is execution state. It sits with the
 * workspace's own clone hashing, its one computer-side caller. The space asks for
 * it through its port (`marketplace/lib/content-hash.ts`), which a boot fills
 * with {@link packageHasher}. The paths and refusals both sides read are the
 * kernel's (`@dorkos/shared/package-runtime-state`).
 *
 * @module services/workspace/package-hash
 */
import { createHash } from 'node:crypto';
import { access, lstat, readdir } from 'node:fs/promises';
import path from 'node:path';
import {
  isRuntimeStatePath,
  RUNTIME_STATE_PATHS,
  ShipsRuntimeStateError,
  TreeUnhashableError,
} from '@dorkos/shared/package-runtime-state';
import { fileSha256Hex } from '@dorkos/shared/file-digest';

/** A regular publisher file whose identity contributes to the package digest. */
export interface PackageContentFile {
  readonly path: string;
  readonly hash: string;
  readonly executable: boolean;
}

/**
 * Hash every regular file under a tree: each file's path, execute bit and
 * byte hash, in path order. Links are never followed or recorded.
 *
 * @param root - The tree.
 * @param skip - Leave this root-relative POSIX path (and anything under it) out.
 * @param onFile - Receives the exact file identities that contribute to the digest.
 * @returns `sha256:<hex>`.
 * @throws {TreeUnhashableError} For an entry that is neither a file, a
 *   directory nor a link.
 */
export async function hashTree(
  root: string,
  skip: (posixPath: string) => boolean = () => false,
  onFile?: (file: PackageContentFile) => void
): Promise<string> {
  return (await hashTreeEntries(root, skip, onFile)).hash;
}

/**
 * {@link hashTree}, with the per-file facts it folded: each file's
 * root-relative path, execute bit and byte hash. What a caller holds in
 * memory to compare files against later is exactly what the hash covers.
 *
 * @param root - The tree.
 * @param skip - Leave this root-relative POSIX path (and anything under it) out.
 * @param onFile - Receives the exact file identities that contribute to the digest.
 * @returns The hash and its files in path order.
 * @throws {TreeUnhashableError} As {@link hashTree}.
 */
export async function hashTreeEntries(
  root: string,
  skip: (posixPath: string) => boolean = () => false,
  onFile?: (file: PackageContentFile) => void
): Promise<{ hash: string; files: { rel: string; executable: boolean; sha256: string }[] }> {
  const files: { rel: string; abs: string; executable: boolean }[] = [];
  const visit = async (rel: string, dir: string): Promise<void> => {
    for (const name of (await readdir(dir)).sort()) {
      const childRel = rel === '' ? name : `${rel}/${name}`;
      if (skip(childRel)) continue;
      const abs = path.join(dir, name);
      const stats = await lstat(abs);
      if (stats.isSymbolicLink()) continue;
      if (stats.isDirectory()) {
        await visit(childRel, abs);
        continue;
      }
      if (!stats.isFile()) throw new TreeUnhashableError(childRel, 'is not a regular file');
      files.push({ rel: childRel, abs, executable: (stats.mode & 0o111) !== 0 });
    }
  };
  await visit('', root);
  files.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  const outer = createHash('sha256');
  const hashed: { rel: string; executable: boolean; sha256: string }[] = [];
  for (const file of files) {
    const bytes = await fileSha256Hex(file.abs);
    onFile?.({ path: file.rel, hash: `sha256:${bytes}`, executable: file.executable });
    outer.update(`F\0${file.rel}\0${file.executable ? 'x' : '-'}\0${bytes}\n`, 'utf8');
    hashed.push({ rel: file.rel, executable: file.executable, sha256: bytes });
  }
  return { hash: `sha256:${outer.digest('hex')}`, files: hashed };
}

/**
 * The one shipped file the install never lands: the root `.npmrc`, which
 * `stage-package.ts` strips before the npm step can read it.
 */
const STRIPPED_AT_ROOT = '.npmrc';

/** What {@link packageContentHash} leaves out. */
function skipsForPackage(posixPath: string): boolean {
  return (
    isRuntimeStatePath(posixPath) ||
    posixPath === STRIPPED_AT_ROOT ||
    // Every `.git`, at any depth: the install strips them (DOR-2326), and an
    // installed folder a person made their own repository hashes as its files.
    // Case-insensitive: `.GIT` is the same folder on macOS and Windows.
    posixPath.toLowerCase().split('/').includes('.git')
  );
}

/**
 * The package's content hash, taken over the STAGED package exactly as it
 * came through the channel, before the npm step: a shipped `node_modules` and
 * lockfile are in it, because npm obeys them and a server the package starts
 * runs that code. The preview, the approval card and the install metadata all
 * carry this one hash; the installer never re-hashes the landed folder after
 * npm wrote into it. A review of a package installed before hashes were
 * recorded takes it over the installed folder instead, as it is now.
 *
 * @param root - A staged package root (or, for that review, an installed one).
 * @param onFile - Receives the exact file identities that contribute to the digest.
 * @returns `sha256:<hex>`.
 * @throws {TreeUnhashableError} See {@link hashTree}.
 */
export function packageContentHash(
  root: string,
  onFile?: (file: PackageContentFile) => void
): Promise<string> {
  return hashTree(root, skipsForPackage, onFile);
}

/**
 * {@link packageContentHash}, with the files it covers.
 *
 * @param root - A staged package root.
 * @param onFile - Receives the exact file identities that contribute to the digest.
 * @throws {TreeUnhashableError} See {@link hashTree}.
 */
export function packageContentEntries(
  root: string,
  onFile?: (file: PackageContentFile) => void
): ReturnType<typeof hashTreeEntries> {
  return hashTreeEntries(root, skipsForPackage, onFile);
}

/**
 * Refuse a staged package that ships any of DorkOS's runtime state
 * ({@link RUNTIME_STATE_PATHS}). Called by the installer on every stage, so a
 * preview, an install and an update all refuse it the same way.
 *
 * Refused rather than stripped: stripping would install a package that is not
 * the one its author published, and silently; a package that ships its own
 * settings, secrets or install record is broken or hostile, and saying so is
 * the honest answer. The package validator's reserved paths
 * (`isReservedPackagePath`, DOR-2245) refuse the same set and more.
 *
 * @param root - The staged package root.
 * @throws {ShipsRuntimeStateError} When it ships one.
 */
export async function assertShipsNoRuntimeState(root: string): Promise<void> {
  for (const kept of RUNTIME_STATE_PATHS) {
    const exists = await access(path.join(root, ...kept.split('/'))).then(
      () => true,
      () => false
    );
    if (exists) throw new ShipsRuntimeStateError(kept);
  }
}

/** What the space asks of this computer's package hash, through its port. */
export interface PackageHasher {
  packageContentHash: typeof packageContentHash;
  packageContentEntries: typeof packageContentEntries;
  assertShipsNoRuntimeState: typeof assertShipsNoRuntimeState;
}

/** This computer's package hash, for a boot to hand the space's port. */
export const packageHasher: PackageHasher = {
  packageContentHash,
  packageContentEntries,
  assertShipsNoRuntimeState,
};
