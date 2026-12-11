/**
 * The supervisor's half of a data update at start-up: read the child's update
 * messages, keep the update's own timers, and report progress.
 *
 * The child sends `migrating` before its first step, step 1 (the backup, taken
 * on the server's main thread) when there is one, `migration-in-worker` once a
 * worker thread has taken the migrations, then a `migration-step` as each
 * step starts and a `migration-heartbeat` every 5 s from the server's main
 * thread, and finally `migrated` or `migration-failed`
 * (`src/server-readiness.ts`). While it runs, the start's silence window is
 * suspended (`main/startup-watchdog/`). Once a worker has the update, a
 * liveness window every report restarts takes its place. An update that fell
 * back to the server's main thread sends no heartbeats, so it gets no liveness
 * window; only the start's overall cap holds, as it does over both. Either one
 * firing fails the start, and the supervisor kills the child; the update's one
 * transaction rolls back, so the data is unchanged.
 *
 * @module main/data-update/watch
 */
import log from 'electron-log';
import { MIGRATION_LIVENESS_MS } from '../../shared/boot-timeouts';
import { DataUpdateFailedError, reportDataUpdate, type DataUpdateCause } from './progress';

/** Why a quiet update was stopped. */
export const UPDATE_WENT_QUIET =
  'DorkOS stopped responding while updating your data. Your data is unchanged.';

/** What the watch needs from the supervisor's start. */
export interface DataUpdateWatchDeps {
  /** Whether this start is still the current one (its child, its wait). */
  isCurrent: () => boolean;
  /** Fail the start; the supervisor kills the child. */
  fail: (err: Error) => void;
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
   * The start's overall cap fired (`main/startup-watchdog/`): an update still
   * under way fails as one that took too long.
   *
   * @param reason - The watchdog's sentence for the person.
   * @returns Whether an update was under way and so took the failure.
   */
  timedOut: (reason: string) => boolean;
  /**
   * Account for a start that failed: an update still under way becomes a
   * {@link DataUpdateFailedError}, and the update's timers stop.
   *
   * @param err - What the start rejected with.
   */
  explain: (err: unknown) => unknown;
  /** Stop the update's timers (a start that succeeded). */
  stop: () => void;
  /** Whether an update is under way (started, not yet finished or failed). */
  running: () => boolean;
}

/** The child's data-update messages (`src/server-readiness.ts`). */
const UPDATE_MESSAGES = new Set<unknown>([
  'migrating',
  'migration-in-worker',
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
  // Only a worker's update heartbeats, so only it is held to the liveness window.
  let inWorker = false;
  let step: number | null = null;
  let total: number | null = null;
  let liveness: NodeJS.Timeout | null = null;

  const stop = (): void => {
    if (liveness) clearTimeout(liveness);
    liveness = null;
  };
  const failWith = (error: string, cause: DataUpdateCause): void => {
    stop();
    deps.fail(new DataUpdateFailedError({ cause, step, total, error }));
  };
  const stillAlive = (): void => {
    if (!inWorker) return;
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
      inWorker = false;
      stop();
      total = numberField(msg, 'total');
      step = null;
      // CI's packaged smoke looks for this line and the "finished" one (`smoke-boot-log.ts`).
      log.info(`[server] Data update started (${total ?? '?'} steps).`);
      const firstBoot = (msg as { firstBoot?: unknown }).firstBoot === true;
      reportDataUpdate({ kind: 'started', total, firstBoot });
    } else if (!running) {
      return true;
    } else if (type === 'migration-in-worker') {
      inWorker = true;
      stillAlive();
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
      reportDataUpdate({ kind: 'finished' });
    } else if (type === 'migration-failed') {
      step = numberField(msg, 'step') ?? step;
      total = numberField(msg, 'total') ?? total;
      const error = (msg as { error?: unknown }).error;
      failWith(typeof error === 'string' && error ? error : 'The data update failed.', 'error');
    }
    return true;
  };

  const timedOut = (reason: string): boolean => {
    if (!running || !deps.isCurrent()) return false;
    failWith(reason, 'too-long');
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

  return { handle, timedOut, explain, stop, running: () => running };
}
