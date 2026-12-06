/**
 * What DorkOS reads from a `file://` marketplace source, a folder on this
 * computer: whether it may read that folder at all, and its optional
 * `dorkos.json` sidecar.
 *
 * A `file://` source is read only inside the directory boundary, the same
 * rule a `file://` package install has followed since DOR-1825 (DOR-2138).
 * The one folder outside it that is always read is the personal marketplace,
 * DorkOS's own folder in the data folder, which a narrowed boundary may leave
 * out. It counts only as itself: a real folder, never a link, so a link put
 * in its place can't stand in for somewhere else. No file is read through a
 * link below a checked folder, and a package from such a source is checked the
 * same way (`source-resolvers/relative-path.ts`).
 *
 * @module services/marketplace/sources/local-source
 */
import { lstat, realpath } from 'node:fs/promises';
import path from 'node:path';
import {
  CATALOG_MAX_BYTES,
  TooLargeError,
  readPackageFileWithin,
} from '@dorkos/shared/bounded-read';
import { isWithinDirectory } from '@dorkos/shared/paths';
import type { Logger } from '@dorkos/shared/logger';
import { parseDorkosSidecar, type DorkosSidecar } from '@dorkos/marketplace';
import { BoundaryError, validateBoundary } from '../../../lib/boundary.js';
import { personalMarketplaceRoot, resolveDorkHome } from '../../../lib/dork-home.js';
import type { MarketplaceSource } from '../types.js';

/** Why a folder outside the directory boundary is not read. */
const OUTSIDE_SENTENCE =
  'DorkOS may not read that folder. Move it inside the folders DorkOS may use.';

/**
 * The real path of `folder` when it is in the personal marketplace, links
 * followed on `folder` only: the personal marketplace itself must be a real
 * folder, never a link, so a link put in its place can't stand in for it.
 */
async function inPersonalMarketplace(folder: string): Promise<string | null> {
  const personal = personalMarketplaceRoot(resolveDorkHome());
  try {
    if (!(await lstat(personal)).isDirectory()) return null;
    const [real, realPersonal] = await Promise.all([realpath(folder), realpath(personal)]);
    return isWithinDirectory(real, realPersonal) ? real : null;
  } catch {
    return null;
  }
}

/**
 * Refuse a folder of a `file://` marketplace source that DorkOS may not read,
 * and say where it really is, so the caller reads there and nowhere a link
 * swapped in afterwards could lead.
 *
 * @param folder - The source's folder, or a package folder in it.
 * @returns Its real path.
 * @throws {BoundaryError} When it is outside the directory boundary and not in
 *   the personal marketplace.
 */
export async function assertLocalSourceAllowed(folder: string): Promise<string> {
  const personal = await inPersonalMarketplace(folder);
  if (personal) return personal;
  try {
    return await validateBoundary(folder);
  } catch (err) {
    // Shown as the source's last fetch on the sources page: plain words, no path.
    if (!(err instanceof BoundaryError) || err.code !== 'OUTSIDE_BOUNDARY') throw err;
    throw new BoundaryError(OUTSIDE_SENTENCE, err.code);
  }
}

/**
 * Read a `dorkos.json` sidecar from a `file://` marketplace source. Sidecars
 * are optional, so a folder DorkOS may not read, a missing file and an
 * invalid one all read as none.
 *
 * @param source - Marketplace source whose `source` field is a `file://` URL.
 * @param folder - The folder that address names.
 * @param logger - Where a skipped or unparseable sidecar is noted.
 * @returns The sidecar, or `null`.
 */
export async function readLocalDorkosSidecar(
  source: MarketplaceSource,
  folder: string,
  logger: Logger
): Promise<DorkosSidecar | null> {
  const root = await assertLocalSourceAllowed(folder).catch(() => null);
  if (root === null) return null;
  let raw: string;
  try {
    // No link is followed below the checked folder (DOR-2138).
    raw = await readPackageFileWithin(
      root,
      path.join('.claude-plugin', 'dorkos.json'),
      CATALOG_MAX_BYTES,
      "The marketplace's dorkos.json"
    );
  } catch (err) {
    if (err instanceof TooLargeError) {
      logger.warn('package-fetcher: local dorkos.json skipped', {
        marketplaceName: source.name,
        error: err.message,
      });
    }
    return null;
  }
  const parsed = parseDorkosSidecar(raw);
  if (!parsed.ok) {
    logger.warn('package-fetcher: local dorkos.json parse failed', {
      marketplaceName: source.name,
      error: parsed.error,
    });
    return null;
  }
  return parsed.sidecar;
}
