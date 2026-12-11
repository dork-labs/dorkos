/**
 * The update-notices slice of the `Transport` interface (DOR-3069, DOR-3829),
 * joined in `transport-slices.ts`: what the background update check found
 * that the person hears about, and their choice to skip a security fix.
 *
 * @module shared/transport-update-notices
 */
import type { UpdateNoticesView } from './marketplace-schemas.js';

/** What the app asks the server about update notices. */
export interface UpdateNoticesTransport {
  /**
   * The security fixes still owed an Inbox card, the ones skipped, and the
   * Marketplace badge's count (`GET /api/marketplace/update-notices`).
   */
  listUpdateNotices(): Promise<UpdateNoticesView>;

  /**
   * Skip a security fix until a newer one is on offer. The person only, and
   * only the version the card showed (`POST /api/marketplace/update-notices/skip`).
   */
  skipSecurityUpdate(installPath: string, version: string): Promise<void>;
}
