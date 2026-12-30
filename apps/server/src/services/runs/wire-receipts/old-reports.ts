/**
 * Counts the reports of each computer the home dropped because they were made
 * longer ago than it keeps receipts (`wire-receiver.ts`), so a person can see
 * that some were lost, and how many. A computer that was off for a week sends
 * them all at once, so they are told together: one count a minute at most.
 *
 * In memory only: a home that restarts inside that minute keeps the log lines
 * and loses the count.
 *
 * @module services/runs/wire-receipts/old-reports
 */
import { logger } from '../../../lib/logger.js';

/** How long the first old report of a computer waits for more before they are told. */
const TELL_AFTER_MS = 60_000;

/**
 * Open the count.
 *
 * @param tell - Told how many reports of one computer were too old since it was last told.
 * @returns Counts one old report of a computer.
 */
export function countOldReports(
  tell: (hostId: string, count: number) => void
): (hostId: string) => void {
  const counts = new Map<string, number>();
  return (hostId) => {
    const before = counts.get(hostId);
    counts.set(hostId, (before ?? 0) + 1);
    if (before !== undefined) return;
    setTimeout(() => {
      const count = counts.get(hostId) ?? 0;
      counts.delete(hostId);
      try {
        tell(hostId, count);
      } catch (error) {
        logger.warn('[runs] could not write how many reports were too old', {
          hostId,
          count,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }, TELL_AFTER_MS).unref();
  };
}
