/**
 * The supervisor's half of a data update at start-up: read the child's update
 * messages, keep the update's own timers, and report progress.
 *
 * The child sends `migrating` before its first step, then a `migration-step`
 * as each step starts and a `migration-heartbeat` every 5 s from the server's
 * main thread, and finally `migrated` or `migration-failed`
 * (`src/server-readiness.ts`). While it runs, the normal boot window is paused
 * and two timers replace it: a liveness window every report restarts, and an
 * overall cap. Either one firing fails the start, and the supervisor kills the
 * child; the update's one transaction rolls back, so the data is unchanged.
 *
 * @module main/data-update/watch
 */
import log from 'electron-log';
import { MIGRATION_LIVENESS_MS, MIGRATION_TIMEOUT_MS } from '../../shared/boot-timeouts';
import { DataUpdateFailedError, reportDataUpdate, type DataUpdateCause } from './progress';

/** Why a quiet update was stopped. */
export const UPDATE_WENT_QUIET =
  'DorkOS stopped responding while updating your data. Your data is unchanged.';

/** Why a long update was stopped. */
export const UPDATE_TOO_LONG =
  `Updating your data took over ${MIGRATION_TIMEOUT_MS / 3_600_000} hours, so DorkOS stopped. ` +
  'Your data is unchanged.';

/** What the watch needs from the supervisor's start. */
export interface DataUpdateWatchDeps {
  /** Whether this start is still the current one (its child, its wait). */
  isCurrent: () => boolean;
  /** Fail the start; the supervisor kills the child. */
  fail: (err: Error) => void;
  /** Stop the normal boot window while the update runs. */
  pauseBootWindow: () => void;
  /** Give the rest of boot a fresh normal window once the update is done. */
  restartBootWindow: () => void;
}

/** One start's view of a data update. */
export interface DataUpdateWatch {
  /**
   * Take one message from the child.
   *
   * @returns Whether it was about the data update.
   */
  handle: (msg: unknown) => boolean;
  /**
   * Account for a start that failed: an update still under way becomes a
   * {@link DataUpdateFailedError}, and the update's timers stop.
   *
   * @param err - What the start rejected with.
   */
  explain: (err: unknown) => unknown;
  /** Stop the update's timers (a start that succeeded). */
  stop: () => void;
}

/** The child's data-update messages (`src/server-readiness.ts`). */
const UPDATE_MESSAGES = new Set<unknown>([
  'migrating',
  'migration-step',
  'migration-heartbeat',
  'migrated',
  'migration-failed',
]);

/** A child message field as a number, or `null`. */
function numberField(msg: unknown, key: string): number | null {
  const value = (msg as Record<string, unknown>)[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** The message's `type`, if it is a `{ type }` message. */
function typeOf(msg: unknown): unknown {
  return typeof msg === 'object' && msg !== null ? (msg as { type?: unknown }).type : undefined;
}

/**
 * Watch one start's data update.
 *
 * @param deps - See {@link DataUpdateWatchDeps}.
 */
export function watchDataUpdate(deps: DataUpdateWatchDeps): DataUpdateWatch {
  let running = false;
  let step: number | null = null;
  let total: number | null = null;
  let liveness: NodeJS.Timeout | null = null;
  let cap: NodeJS.Timeout | null = null;

  const stop = (): void => {
    if (liveness) clearTimeout(liveness);
    if (cap) clearTimeout(cap);
    liveness = cap = null;
  };
  const failWith = (error: string, cause: DataUpdateCause): void => {
    stop();
    deps.fail(new DataUpdateFailedError({ cause, step, total, error }));
  };
  const stillAlive = (): void => {
    if (liveness) clearTimeout(liveness);
    liveness = setTimeout(() => failWith(UPDATE_WENT_QUIET, 'stalled'), MIGRATION_LIVENESS_MS);
  };

  const handle = (msg: unknown): boolean => {
    const type = typeOf(msg);
    if (!UPDATE_MESSAGES.has(type)) return false;
    // A child already given up on, or a start already settled: not ours.
    if (!deps.isCurrent()) return true;
    if (type === 'migrating') {
      running = true;
      total = numberField(msg, 'total');
      step = null;
      deps.pauseBootWindow();
      // CI's packaged smoke looks for this line and the "finished" one (`smoke-boot-log.ts`).
      log.info(`[server] Data update started (${total ?? '?'} steps).`);
      cap = setTimeout(() => failWith(UPDATE_TOO_LONG, 'too-long'), MIGRATION_TIMEOUT_MS);
      stillAlive();
      const firstBoot = (msg as { firstBoot?: unknown }).firstBoot === true;
      reportDataUpdate({ kind: 'started', total, firstBoot });
    } else if (!running) {
      return true;
    } else if (type === 'migration-step') {
      step = numberField(msg, 'step') ?? step;
      total = numberField(msg, 'total') ?? total;
      stillAlive();
      if (step !== null && total !== null) reportDataUpdate({ kind: 'step', step, total });
    } else if (type === 'migration-heartbeat') {
      stillAlive();
    } else if (type === 'migrated') {
      running = false;
      stop();
      log.info('[server] Data update finished.');
      deps.restartBootWindow();
      reportDataUpdate({ kind: 'finished' });
    } else if (type === 'migration-failed') {
      step = numberField(msg, 'step') ?? step;
      total = numberField(msg, 'total') ?? total;
      const error = (msg as { error?: unknown }).error;
      failWith(typeof error === 'string' && error ? error : 'The data update failed.', 'error');
    }
    return true;
  };

  const explain = (err: unknown): unknown => {
    stop();
    if (!running) return err;
    running = false;
    // The child died mid-update some other way: still the update's failure.
    const failure =
      err instanceof DataUpdateFailedError
        ? err
        : new DataUpdateFailedError({
            cause: 'error',
            step,
            total,
            error: err instanceof Error ? err.message : String(err),
          });
    log.error(
      `[server] Data update failed at step ${step ?? '?'} of ${total ?? '?'}: ${failure.message}`
    );
    reportDataUpdate({ kind: 'failed', failure: failure.failure });
    return failure;
  };

  return { handle, explain, stop };
}
