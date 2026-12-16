/**
 * Flush what still points at a Claude folder when a person marks it never-use,
 * or takes it off that list (DOR-3418).
 *
 * The list lives in `services/health`, which cannot reach the Claude runtime,
 * so the two meet here. Wired by the server's startup only: `dorkos config`
 * has no processes or watchers to flush. A composition root: it may import
 * every side.
 *
 * @module startup/never-use-flush
 */
import {
  isNeverUseClaudeFolder,
  onNeverUseFoldersChange,
} from '../services/health/account-signin-policy.js';
import { applyNeverUseChange } from '../services/runtimes/claude-code/account-switch.js';
import { logger } from '../lib/logger.js';

/**
 * Run the runtime's never-use flush after every saved change, one at a time so
 * two quick changes cannot interleave a watcher restart.
 *
 * @returns Stops listening.
 */
export function wireNeverUseFlush(): () => void {
  let chain = Promise.resolve();
  return onNeverUseFoldersChange(() => {
    // Caught here, so one failed flush never stops the ones after it.
    chain = chain
      .then(() => applyNeverUseChange(isNeverUseClaudeFolder))
      .catch((err: unknown) => {
        logger.warn('[never-use-flush] a flush failed', {
          error: err instanceof Error ? err.message : String(err),
        });
      });
  });
}
