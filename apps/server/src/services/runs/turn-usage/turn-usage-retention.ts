/**
 * How long the turn usage ledger keeps its rows (DOR-5017): the
 * `turnUsage.retentionMonths` setting, 13 months unless a person or an agent
 * allowed to changed it, never under a month. Pruned at start-up and once a
 * day after, a batch at a time (`turn-usage-store.ts`).
 *
 * @module services/runs/turn-usage/turn-usage-retention
 */
import { TURN_USAGE_MIN_RETENTION_MONTHS } from '@dorkos/shared/config-schema';
import type { TurnUsageStore } from '@dorkos/shared/turn-port';
import { logger } from '../../../lib/logger.js';

/** How often the ledger is pruned after start-up. */
const TURN_USAGE_PRUNE_INTERVAL_MS = 24 * 60 * 60 * 1000;

/**
 * The time before which rows go: `months` calendar months before `now`, never
 * less than the floor, so a bad stored value can never wipe the history.
 *
 * @param now - The current time.
 * @param months - The retention setting.
 * @internal Exported for testing.
 */
export function turnUsageCutoff(now: Date, months: number): string {
  const kept = Math.max(TURN_USAGE_MIN_RETENTION_MONTHS, Math.floor(months));
  const cutoff = new Date(now.getTime());
  cutoff.setUTCMonth(cutoff.getUTCMonth() - kept);
  return cutoff.toISOString();
}

/** What a prune reads. */
export interface TurnUsageRetentionDeps {
  /** The ledger, once the run record is installed. */
  ledger: () => TurnUsageStore | undefined;
  /** The current retention setting, in months. */
  retentionMonths: () => number;
  /** The clock; the real one when not given. */
  now?: () => Date;
}

/**
 * Prune the ledger once. Never throws: a failed prune is logged and tried
 * again at the next one.
 *
 * @param deps - The ledger, the setting and the clock.
 * @returns How many rows went.
 * @internal Exported for testing.
 */
export function pruneTurnUsage(deps: TurnUsageRetentionDeps): number {
  try {
    const ledger = deps.ledger();
    if (!ledger) return 0;
    const went = ledger.prune(
      turnUsageCutoff((deps.now ?? (() => new Date()))(), deps.retentionMonths())
    );
    if (went > 0) logger.info('[runs] pruned old turn usage', { rows: went });
    return went;
  } catch (err) {
    logger.warn('[runs] could not prune turn usage', {
      error: err instanceof Error ? err.message : String(err),
    });
    return 0;
  }
}

/** The daily prune, while one runs. */
let daily: ReturnType<typeof setInterval> | undefined;

/**
 * Prune now, then once a day. Replaces any earlier daily prune, and never
 * keeps the process alive, so shutdown has nothing to clear.
 *
 * @param deps - The ledger, the setting and the clock.
 */
export function startTurnUsageRetention(deps: TurnUsageRetentionDeps): void {
  stopTurnUsageRetention();
  pruneTurnUsage(deps);
  daily = setInterval(() => pruneTurnUsage(deps), TURN_USAGE_PRUNE_INTERVAL_MS);
  daily.unref?.();
}

/** Stop the daily prune, if one runs. */
function stopTurnUsageRetention(): void {
  if (daily) clearInterval(daily);
  daily = undefined;
}
