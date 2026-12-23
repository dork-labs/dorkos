/**
 * Infrastructure startup steps (spec `computer-side-starts-alone` §7.1, I6):
 * what both sides stand on, composed by `index.ts` `start()` and by
 * `harness-boot.ts` instead of each keeping its own copy.
 *
 * @module startup/compose/infra
 */
import { initConfigManager, ConfigBootError } from '../../services/core/config-manager.js';
import { logger } from '../../lib/logger.js';

/** How {@link openSettings} meets a settings file DorkOS cannot use. */
export interface OpenSettingsOptions {
  /**
   * `exit`: say why on stderr and stop the process (the full server). `throw`:
   * let the error reach the caller (the eval harness, which reports it itself).
   */
  onBadSettings: 'exit' | 'throw';
}

/**
 * Open the settings store for `dorkHome`. Every other step reads settings, so
 * this runs before any of them.
 *
 * @param dorkHome - The data directory the settings file lives in.
 * @param options - See {@link OpenSettingsOptions}.
 */
export function openSettings(dorkHome: string, options: OpenSettingsOptions): void {
  try {
    initConfigManager(dorkHome);
  } catch (error) {
    if (options.onBadSettings === 'throw' || !(error instanceof ConfigBootError)) throw error;
    // The settings file is intact and DorkOS cannot use it, so stopping is the
    // honest outcome: booting on defaults would quietly run with someone else's
    // security posture. Same stderr reasoning as the instance lock: an
    // operator starting from a terminal has to see this.
    logger.error(error.message);
    console.error(`\n${error.message}\n`);
    process.exit(1);
  }
}
