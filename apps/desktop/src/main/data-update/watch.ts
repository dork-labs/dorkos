/**
 * The supervisor's half of a data update at start-up: read the child's update
 * messages, keep the update's own timers, and report progress.
 *
 * An update has four steps: the backup, the migrations, checking open chats,
 * and starting DorkOS. The child sends `migrating` first, a `migration-step` as
 * each step starts, `migration-in-worker` once a worker thread has taken the
 * migrations and a `migration-heartbeat` every 5 s while it has them, then
 * `migrated` once they committed; steps 3 and 4 are the server's own boot, and
 * the update is over when the server is ready ({@link DataUpdateWatch.finish}),
 * or `migration-failed` says where it stopped (`src/server-readiness.ts`).
 * A start with no update only names steps 3 and 4 (`boot-step`), and
 * `boot-failed` says where it stopped; its failure stays the start's own error,
 * reported besides as `start-failed` for a start-up window already open.
 *
 * Until `migrated` the start's silence window is suspended
 * (`main/startup-watchdog/`). Once a worker has the migrations, a liveness
 * window every report restarts takes its place. Migrations that fell back to
 * the server's main thread send no heartbeats, so they get no liveness window;
 * only the start's overall cap holds, as it does over the whole update. After
 * `migrated` the silence window is back. Any of them firing fails the start,
 * and the supervisor kills the child; before `migrated` the migrations' one
 * transaction rolls back, so the data is unchanged.
 *
 * @module main/data-update/watch
 */
import log from 'electron-log';
import { MIGRATION_LIVENESS_MS } from '../../shared/boot-timeouts';
import type { DataUpdateMigration } from '../../shared/data-update-page';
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
   * A start timer fired (`main/startup-watchdog/`): an update still under way
   * fails as one that went quiet (`silent`) or took too long (`cap`).
   *
   * @param reason - The watchdog's sentence for the person.
   * @param kind - Which timer fired.
   * @returns Whether an update was under way and so took the failure.
   */
  timedOut: (reason: string, kind: 'silent' | 'cap') => boolean;
  /**
   * Account for a start that failed: an update still under way becomes a
   * {@link DataUpdateFailedError}, and the update's timers stop. Any other
   * failure is returned as it was, and reported as `start-failed`.
   *
   * @param err - What the start rejected with.
   */
  explain: (err: unknown) => unknown;
  /** The server is ready: an update under way is over, and its timers stop. */
  finish: () => void;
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
  'boot-step',
  'boot-failed',
]);

/** A start with no update names its steps as the server does (`DATA_UPDATE_STEPS`). */
const BOOT_STEPS: Record<string, number> = { 'check-chats': 3, start: 4 };

/** A child message field as a non-empty string, or `null`. */
function stringField(msg: unknown, key: string): string | null {
  const value = (msg as Record<string, unknown>)[key];
  return typeof value === 'string' && value ? value : null;
}

/** A child message field as a number, or `null`. */
function numberField(msg: unknown, key: string): number | null {
  const value = (msg as Record<string, unknown>)[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** A failure's `migration`, when it has a usable one; anything else is dropped. */
function migrationField(msg: unknown): DataUpdateMigration | undefined {
  const value = (msg as { migration?: unknown }).migration;
  if (typeof value !== 'object' || value === null) return undefined;
  const index = numberField(value, 'index');
  const total = numberField(value, 'total');
  const tag = (value as { tag?: unknown }).tag;
  if (index === null || total === null || typeof tag !== 'string' || !tag) return undefined;
  return { index, total, tag };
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
  // Only a worker's migrations heartbeat, so only they are held to the liveness window.
  let inWorker = false;
  // The migrations committed: steps 3 and 4 run, and the data is updated.
  let changed = false;
  let firstBoot = false;
  let step: number | null = null;
  let total: number | null = null;
  let liveness: NodeJS.Timeout | null = null;
  // A start with no update: the step it reached, why it stopped, and the server's words.
  let bootStep: number | null = null;
  let bootCause: DataUpdateCause = 'error';
  let bootError: string | null = null;

  const stop = (): void => {
    if (liveness) clearTimeout(liveness);
    liveness = null;
  };
  const failWith = (
    error: string,
    cause: DataUpdateCause,
    migration?: DataUpdateMigration
  ): void => {
    stop();
    deps.fail(
      new DataUpdateFailedError({
        kind: firstBoot ? 'setup' : 'update',
        cause,
        step,
        total,
        error,
        changed,
        ...(migration && { migration }),
      })
    );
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
    if (type === 'boot-step' || type === 'boot-failed') {
      // Sent only when no update ran, so never while one is under way.
      const reached = BOOT_STEPS[stringField(msg, 'name') ?? ''] ?? null;
      if (running || reached === null) return true;
      bootStep = reached;
      if (type === 'boot-failed') bootError = stringField(msg, 'error');
      else reportDataUpdate({ kind: 'boot-step', step: reached });
    } else if (type === 'migrating') {
      running = true;
      inWorker = false;
      changed = false;
      stop();
      total = numberField(msg, 'total');
      step = null;
      // CI's packaged smoke looks for this line and the "finished" one (`smoke-boot-log.ts`).
      log.info(`[server] Data update started (${total ?? '?'} steps).`);
      firstBoot = (msg as { firstBoot?: unknown }).firstBoot === true;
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
      // The server's boot goes on, beating as ever; the start's silence window holds it now.
      inWorker = false;
      changed = true;
      stop();
      log.info('[server] Data updated; DorkOS is starting.');
      reportDataUpdate({ kind: 'updated' });
    } else if (type === 'migration-failed') {
      step = numberField(msg, 'step') ?? step;
      total = numberField(msg, 'total') ?? total;
      changed ||= (msg as { changed?: unknown }).changed === true;
      const error = (msg as { error?: unknown }).error;
      const message = typeof error === 'string' && error ? error : 'The data update failed.';
      failWith(message, 'error', migrationField(msg));
    }
    return true;
  };

  const timedOut = (reason: string, kind: 'silent' | 'cap'): boolean => {
    if (!deps.isCurrent()) return false;
    if (!running) {
      // The start's own failure; the window, if open, words it by the timer.
      bootCause = kind === 'silent' ? 'stalled' : 'too-long';
      return false;
    }
    failWith(reason, kind === 'silent' ? 'stalled' : 'too-long');
    return true;
  };

  const finish = (): void => {
    stop();
    if (!running) return;
    running = false;
    // CI's packaged smoke looks for this line (`smoke-boot-log.ts`).
    log.info('[server] Data update finished.');
    reportDataUpdate({ kind: 'finished' });
  };

  const explain = (err: unknown): unknown => {
    stop();
    const message = err instanceof Error ? err.message : String(err);
    if (!running) {
      reportDataUpdate({
        kind: 'start-failed',
        failure: {
          kind: 'start',
          cause: bootCause,
          step: bootStep,
          total: null,
          error: bootError ?? message,
          changed: false,
        },
      });
      return err;
    }
    running = false;
    // The child died mid-update some other way: still the update's failure.
    const failure =
      err instanceof DataUpdateFailedError
        ? err
        : new DataUpdateFailedError({
            kind: firstBoot ? 'setup' : 'update',
            cause: 'error',
            step,
            total,
            error: message,
            changed,
          });
    log.error(
      `[server] Data update failed at step ${step ?? '?'} of ${total ?? '?'}: ${failure.message}`
    );
    reportDataUpdate({ kind: 'failed', failure: failure.failure });
    return failure;
  };

  return { handle, timedOut, explain, finish, running: () => running };
}
