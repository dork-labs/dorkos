/**
 * The first step of startup: resolve the data directory, start the logger,
 * claim the directory for this process, and clear what a previous run left behind.
 *
 * Moved out of `index.ts`; it runs at the same point in `start()`. The claim
 * itself is `claimDataHome` (`compose/infra.ts`), which the computer entry runs
 * too; the move staging is the full server's own.
 *
 * @module startup/steps/data-directory
 */
import { claimReplayIsolation } from '../../lib/replay/isolation.js';
import { ReplayHome } from '../../services/runtimes/test-mode/replay/home.js';
import { resolveDorkHome } from '../../lib/dork-home.js';
import { env } from '../../env.js';
import { initLogger, logger } from '../../lib/logger.js';
import path from 'path';
import { claimDataHome } from '../compose/infra.js';
import { initMoveStaging } from '../../services/core/cloud/community-move-upload.js';
import type { ServerRefs } from '../server-refs.js';

/** What {@link claimDataDirectory} reads from the startup steps before it. */
export interface ClaimDataDirectoryInput {
  PORT: number;
}

/**
 * Resolve and claim the data directory, then sweep what the last run left in it.
 *
 * @param refs - The server's live references, which shutdown reads.
 * @param built - What the steps before this one built.
 */
export async function claimDataDirectory(refs: ServerRefs, built: ClaimDataDirectoryInput) {
  const { PORT } = built;
  // Resolve data directory once and make it available to all downstream services.
  // Priority: DORK_HOME env var > .temp/.dork (dev) > ~/.dork (production)
  const dorkHome = resolveDorkHome();
  if (claimReplayIsolation(dorkHome)) {
    if (!env.DORKOS_REPLAY_RECORDING) throw new Error('Recorded demo needs a recording.');
    new ReplayHome(dorkHome);
  }
  // eslint-disable-next-line no-restricted-syntax -- write (not read): broadcasts resolved dorkHome to services loaded after this point
  process.env.DORK_HOME = dorkHome;
  console.log(`[DorkOS] Data directory: ${dorkHome}`);

  const logLevel = env.DORKOS_LOG_LEVEL;
  initLogger({ level: logLevel, logDir: path.join(dorkHome, 'logs') });

  // The claim, the shell-check folder and the leftover sweep, shared with the
  // computer entry so both take the same lock (`compose/infra.ts`, E4).
  const claimed = await claimDataHome(dorkHome, { port: PORT, onTaken: 'exit' });
  refs.releaseInstanceLock = claimed.release;
  const { backgroundWorkCutShort } = claimed;

  // Empty the hosted-community move staging directory. A copy a previous run
  // left behind can never be sent: its upload token died with that process.
  // After the instance lock for the same reason as the sweep above.
  await initMoveStaging(dorkHome).catch((error: unknown) => {
    logger.warn('[DorkOS] could not set up community move staging', {
      error: error instanceof Error ? error.message : String(error),
    });
  });
  return { dorkHome, logLevel, backgroundWorkCutShort };
}

/** What {@link claimDataDirectory} hands the steps after it. */
export type ClaimDataDirectoryResult = Awaited<ReturnType<typeof claimDataDirectory>>;
