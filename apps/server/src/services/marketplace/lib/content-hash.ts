/**
 * The space's port to a package's content hash (DOR-2306; C23b part 2b).
 *
 * A person's approval of a global package binds the hash of the code that
 * arrived from its source. Taking that hash reads the package's files on the
 * computer's disk, which is execution state, so the hashing lives on the
 * computer side (`workspace/package-hash.ts`, where the threat boundary and what the
 * hash covers are written down). The space asks through this port, which each
 * boot fills ({@link setPackageHasher}); unfilled, every ask fails loudly
 * rather than approving an unhashed package. The paths and refusals both sides
 * read are the kernel's (`@dorkos/shared/package-runtime-state`), re-exported here for
 * the space's callers.
 *
 * @module services/marketplace/lib/content-hash
 */
import type { PackageContentFile, PackageHasher } from '../../workspace/package-hash.js';

export {
  isRuntimeStatePath,
  RUNTIME_STATE_PATHS,
  ShipsRuntimeStateError,
  TreeUnhashableError,
} from '@dorkos/shared/package-runtime-state';
export type { PackageContentFile, PackageHasher };

let hasher: PackageHasher | undefined;

/**
 * Hand the space the computer's package hash, or take it back.
 *
 * @param next - The computer's hasher (`workspace/package-hash.ts`'s `packageHasher`).
 */
export function setPackageHasher(next: PackageHasher | undefined): void {
  hasher = next;
}

/** The computer's hasher, or a loud failure before a boot hands it in. */
function computerHasher(): PackageHasher {
  if (!hasher) throw new Error('No package hash is wired, so a package cannot be hashed.');
  return hasher;
}

/**
 * The package's content hash, taken over the staged package exactly as it
 * came through the channel, before the npm step (`core/package-hash`).
 *
 * @param root - A staged package root (or, for a review of an older install, an installed one).
 * @param onFile - Receives the exact file identities that contribute to the digest.
 * @returns `sha256:<hex>`.
 * @throws {TreeUnhashableError} For an entry that is neither a file, a directory nor a link.
 */
export function packageContentHash(
  root: string,
  onFile?: (file: PackageContentFile) => void
): Promise<string> {
  return computerHasher().packageContentHash(root, onFile);
}

/**
 * {@link packageContentHash}, with the files it covers.
 *
 * @param root - A staged package root.
 * @param onFile - Receives the exact file identities that contribute to the digest.
 * @throws {TreeUnhashableError} As {@link packageContentHash}.
 */
export function packageContentEntries(
  root: string,
  onFile?: (file: PackageContentFile) => void
): ReturnType<PackageHasher['packageContentEntries']> {
  return computerHasher().packageContentEntries(root, onFile);
}

/**
 * Refuse a staged package that ships any of DorkOS's runtime state.
 *
 * @param root - The staged package root.
 * @throws {ShipsRuntimeStateError} When it ships one.
 */
export function assertShipsNoRuntimeState(root: string): Promise<void> {
  return computerHasher().assertShipsNoRuntimeState(root);
}
