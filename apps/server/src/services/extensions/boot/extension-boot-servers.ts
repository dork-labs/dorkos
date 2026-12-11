/**
 * Start every enabled extension's server half once, in the first start's one
 * boot pass. Moved out of `extension-manager.ts` (Hard Rule 9).
 *
 * @module services/extensions/boot/extension-boot-servers
 */
import type { ExtensionRecord } from '@dorkos/extension-api';
import { logger } from '../../../lib/logger.js';
import { whileStartingServerHalves } from './extension-readiness.js';

/**
 * Start each record's server half that `needsServer` names, one at a time.
 *
 * One extension's server init is isolated from the rest: an unexpected throw
 * from one (as opposed to the ordinary `{ ok: false }` result an expected
 * failure returns) must not abort the loop and leave every extension AFTER it
 * unstarted too. The failure is still logged at `error` with the extension's
 * id, so it stays visible rather than silently skipped.
 *
 * @param records - Every record the first scan produced.
 * @param needsServer - Whether a record's server half should start.
 * @param start - Starts one record's server half.
 * @param halt - Throws to stop before the next start (DorkOS is stopping).
 */
export async function startBootServers(
  records: Iterable<ExtensionRecord>,
  needsServer: (record: ExtensionRecord) => boolean,
  start: (record: ExtensionRecord) => Promise<{ ok: boolean; error?: string }>,
  halt: () => void = () => undefined
): Promise<void> {
  // A turn an app's `register()` starts skips the turn-start wait: it is part of this start.
  await whileStartingServerHalves(async () => {
    for (const record of Array.from(records).filter(needsServer)) {
      // Outside the `try`: a halt (DorkOS stopping) ends the loop, not one start.
      halt();
      try {
        const result = await start(record);
        if (!result.ok) {
          logger.warn(`[Extensions] Server init skipped for ${record.id}: ${result.error}`);
        }
      } catch (err) {
        logger.error(
          `[Extensions] Server init threw an unexpected error for ${record.id} — skipping it and continuing with the rest`,
          err
        );
      }
    }
  });
}
