/**
 * Relative-path source resolver. Resolves a plugin already present in the
 * cloned marketplace tree. No clone, no fetch — just a path join + exists
 * check.
 *
 * Returned descriptors carry the sentinel commit SHA `'relative-path'`,
 * which {@link MarketplaceCache} short-circuits so relative-path plugins
 * are never written to the content-addressable package cache (they live
 * inside an already-cached marketplace clone).
 *
 * @module services/marketplace/source-resolvers/relative-path
 */
import path from 'node:path';
import { access } from 'node:fs/promises';
import { RELATIVE_PATH_SENTINEL_SHA, type ResolvedSourceDescriptor } from '@dorkos/marketplace';
import type { FetchedPackage, FetchPackageOptions } from '../package-fetcher.js';
import { PackageNotFoundError } from '../errors.js';
import { assertLocalSourceAllowed } from '../sources/local-source.js';
import { assertPackageInTree } from '../lib/package-paths.js';

/**
 * Resolve a relative-path plugin source against an already-cloned
 * marketplace tree.
 *
 * @param resolved - The resolved source descriptor (a relative-path entry).
 * @param opts - The original {@link FetchPackageOptions} request — only
 *   `packageName` is read for the error message; nothing else is consulted.
 * @returns A {@link FetchedPackage} pointing at the joined directory.
 * @throws {PackageNotFoundError} when the joined path does not exist on disk.
 * @throws {BoundaryError} when DorkOS may not read that folder (DOR-2138).
 * @throws {PathEscapeError} when it is a link out of the marketplace's folder.
 */
export async function relativePathResolver(
  resolved: Extract<ResolvedSourceDescriptor, { type: 'relative-path' }>,
  // The opts parameter is part of the resolver contract but unused in the
  // relative-path path — kept for symmetry with the other resolvers.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  opts: FetchPackageOptions
): Promise<FetchedPackage> {
  // A file:// marketplace's package is read where it is, from the cached
  // listing, so it is held here to the rule the listing is (DOR-2138). The
  // marketplace's own folder is checked before anything is looked up in it, so
  // a folder DorkOS may not read answers the same whatever is inside.
  await assertLocalSourceAllowed(resolved.marketplaceRoot);
  const fullPath = path.join(resolved.marketplaceRoot, resolved.path);
  // A linked package folder must not lead out of its marketplace (DOR-2642).
  await assertPackageInTree(resolved.marketplaceRoot, fullPath);
  try {
    await access(fullPath);
  } catch {
    throw new PackageNotFoundError(`Plugin path ${resolved.path} not found in its marketplace`);
  }
  // Read from the real folder that was checked.
  const real = await assertLocalSourceAllowed(fullPath);
  return { path: real, commitSha: RELATIVE_PATH_SENTINEL_SHA, fromCache: true };
}
