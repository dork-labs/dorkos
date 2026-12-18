/**
 * What an undo checks before it reinstalls anything (DOR-4852, Security's
 * DOR-4856 point 7): that there is a previous version, that it is the one the
 * undo's card bound, and that its kept files still hash to it.
 *
 * @module services/marketplace/previous/revert-checks
 */
import type { InstallRequest } from '../types.js';
import { keptVersionIsWhole, readKeptVersion, type KeptVersion } from './kept-version.js';

/** An undo DorkOS refused before changing anything. */
export class RevertRefusedError extends Error {
  /**
   * Build the error.
   *
   * @param packageName - The package.
   * @param reason - Why, in a few plain words.
   */
  constructor(
    readonly packageName: string,
    readonly reason: string
  ) {
    super(`DorkOS did not undo the update of "${packageName}": ${reason}. Nothing was changed.`);
    this.name = 'RevertRefusedError';
  }
}

/**
 * The installation's kept previous version, held to the undo's card, or the
 * refusal. Call it under the install root's lock.
 *
 * @param dorkHome - The data directory.
 * @param installRoot - The installation.
 * @param req - The undo's request: `approvedContentHash` is what its card bound.
 * @param refuse - Records and throws the refusal.
 */
export async function keptPreviousVersion(
  dorkHome: string,
  installRoot: string,
  req: InstallRequest,
  refuse: (reason: string) => never
): Promise<KeptVersion> {
  const kept = await readKeptVersion(dorkHome, installRoot, 'previous');
  if (!kept) return refuse('there is no earlier version to go back to');
  if (kept.facts.name !== req.name) return refuse('the kept version is another package');
  if (req.approvedContentHash === undefined) {
    return refuse('nobody approved going back to the earlier version');
  }
  if (kept.facts.contentHash !== req.approvedContentHash) {
    return refuse('the earlier version is not the one you were shown');
  }
  if (!(await keptVersionIsWhole(kept))) {
    return refuse('the earlier version’s kept files changed after they were kept');
  }
  return kept;
}
