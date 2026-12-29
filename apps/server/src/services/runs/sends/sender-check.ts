/**
 * The sender check as a launch asks it, where a check that breaks answers too.
 *
 * @module services/runs/sends/sender-check
 */
import { logError, logger } from '../../../lib/logger.js';
import type { TurnRun } from '../run-store.js';

/** How soon a launch whose sender could not be checked looks again. */
const RECHECK_MS = 5_000;

/**
 * Whether a run's sender may still send, as its launch begins; a run whose
 * sender may not is ended here.
 *
 * @param ask.check - The check (`SpaceTurnPort.callerRevoked`), when one is wired.
 * @param ask.end - End the run, all or nothing.
 * @param run - The run, `queued`.
 * @returns `gone` to start nothing, a time to look again when that could not be
 *   read or saved (the message keeps its place), or `undefined` to go on.
 */
export function senderAtLaunch(
  ask: { check: ((run: TurnRun) => boolean) | undefined; end: () => void },
  run: TurnRun
): 'gone' | { retryAt: number } | undefined {
  try {
    if (ask.check?.(run) !== true) return undefined;
    ask.end();
    return 'gone';
  } catch (err) {
    logger.error('[runs] could not check a message’s sender, so it waits', {
      runId: run.id,
      ...logError(err),
    });
    return { retryAt: Date.now() + RECHECK_MS };
  }
}
