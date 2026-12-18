/**
 * The package-undo slice of the `Transport` interface (DOR-4852), joined in
 * `transport-slices.ts`: putting back the version a person approved before
 * an installation's last update.
 *
 * @module shared/transport-package-undo
 */
import type { RevertUpdateOptions, RevertUpdateResult } from './marketplace-schemas.js';

/** What the app asks the server about undoing a package update. */
export interface PackageUndoTransport {
  /**
   * Put back the version a person approved before an installation's last
   * update, held to what the installed list's `undo` showed
   * (`POST /api/marketplace/packages/{name}/reversal`). The server holds it
   * until the owner confirms it's them.
   *
   * @param name - The package.
   * @param opts - The installation, and the earlier version's content hash.
   */
  revertMarketplaceUpdate(name: string, opts: RevertUpdateOptions): Promise<RevertUpdateResult>;
}
