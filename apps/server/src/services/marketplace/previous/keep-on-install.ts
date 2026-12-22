/**
 * Keep the kept-version slots in step with what is installed (DOR-4852 undo).
 * Called once an install, update or undo has landed:
 *
 * - an install or update a person approved keeps its bytes as `current`, and
 *   an update first moves the old `current` to `previous`, which undo offers;
 * - an undo moves `previous` back to `current` and keeps nothing more, so an
 *   undo is never itself undone;
 * - anything installed without an approval forgets the installation's kept
 *   versions, so a slot never names bytes other than the ones before it.
 *
 * Never fails the install it follows: the files already landed, and a slot
 * that could not be written only means there is nothing to undo.
 *
 * @module services/marketplace/previous/keep-on-install
 */
import type { Logger } from '@dorkos/shared/logger';
import type { InstallResult } from '../types.js';
import type { StagedPackage } from '../installer/staging.js';
import {
  dropKeptSlot,
  dropKeptVersions,
  keepCurrentVersion,
  moveKeptVersion,
} from './kept-version.js';

/** What landed, and how. */
export interface LandedVersion {
  dorkHome: string;
  logger: Pick<Logger, 'warn'>;
  /** The content hash a person approved, when one did. */
  approvedContentHash?: string;
  /** The staged package that was installed. */
  staged: StagedPackage;
  /** What the install answered. */
  result: InstallResult;
  /** Whether this replaced an installed version (an update or an undo). */
  replacing: boolean;
}

/**
 * Update the installation's kept versions after something landed.
 *
 * @param landed - What landed, and how.
 */
export async function keepLandedVersion(landed: LandedVersion): Promise<void> {
  const { dorkHome, result, staged, approvedContentHash } = landed;
  if (!result.ok) return;
  try {
    if (approvedContentHash === undefined) {
      await dropKeptVersions(dorkHome, result.installPath);
      return;
    }
    if (staged.restoredFromKept) {
      await moveKeptVersion(dorkHome, result.installPath, 'previous', 'current');
      return;
    }
    // Only an update has a version before it; a fresh install has none, so a
    // `previous` left from before can never be offered as "before this".
    if (landed.replacing) {
      await moveKeptVersion(dorkHome, result.installPath, 'current', 'previous');
    } else {
      await dropKeptSlot(dorkHome, result.installPath, 'previous');
    }
    const kept = await keepCurrentVersion(dorkHome, staged.packagePath, {
      name: result.packageName,
      installPath: result.installPath,
      version: result.version,
      contentHash: approvedContentHash,
      ...(staged.commitSha ? { commitSha: staged.commitSha } : {}),
      resolved: staged.resolved,
      ...(staged.sourceKey !== undefined && { sourceKey: staged.sourceKey }),
    });
    if (!kept) {
      landed.logger.warn('[marketplace] kept nothing to undo: the files no longer match', {
        installPath: result.installPath,
      });
    }
  } catch (err) {
    landed.logger.warn('[marketplace] could not keep this version for undo', {
      installPath: result.installPath,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
