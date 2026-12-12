/**
 * What an install records about itself (DOR-2245, DOR-2306): where it came
 * from, as the installed-files record keeps it, and the content hash and npm
 * resolution fingerprint its install metadata carries.
 *
 * @module services/marketplace/installer/metadata
 */
import path from 'node:path';
import type { SourceKey } from '@dorkos/marketplace';
import type { ResolvedPackageSource } from '../package-resolver.js';
import type { RecordSource } from '../lib/records/installed-files.js';
import { packageContentHash, type PackageContentFile } from '../lib/content-hash.js';
import { NpmResolutionCollector } from '../lib/npm-resolution.js';

/** The preview hash bound to an existing owner confirmation, carried inside the server. */
export interface OwnerConfirmedInstallContent {
  readonly kind: 'owner-step-up';
  readonly contentHash: string;
}

/**
 * Where an install came from, as the installed-files record keeps it
 * (DOR-2245): the fetched source key's clone URL, subpath and ref, or the
 * local directory a local install copied. Compared later with the ref ignored.
 *
 * @internal
 */
export function recordSourceOf(
  sourceKey: SourceKey | undefined,
  resolved: ResolvedPackageSource
): RecordSource | undefined {
  if (sourceKey) {
    return { cloneUrl: sourceKey.cloneUrl, subpath: sourceKey.subpath, ref: sourceKey.ref };
  }
  if (resolved.localPath) return { localPath: path.resolve(resolved.localPath) };
  return undefined;
}

/**
 * A staged package's content hash for the install metadata, or nothing when
 * it cannot be hashed (DOR-2306), and from the same walk the fingerprint of
 * what steers npm to exact library versions (DOR-2393, `lib/npm-resolution.ts`),
 * left out when a part of it cannot be read.
 *
 * @param installPath - The staged package root, as it arrived.
 * @param onFile - Receives identities from the same hash walk.
 * @internal
 */
export async function recordableContentHash(
  installPath: string,
  onFile?: (file: PackageContentFile) => void
): Promise<{ contentHash?: string; npmResolutionFingerprint?: string }> {
  try {
    const resolution = new NpmResolutionCollector();
    const contentHash = await packageContentHash(installPath, (file) => {
      resolution.onFile(file);
      onFile?.(file);
    });
    const { fingerprint } = await resolution.finish(installPath);
    return { contentHash, ...(fingerprint !== null && { npmResolutionFingerprint: fingerprint }) };
  } catch {
    return {};
  }
}
