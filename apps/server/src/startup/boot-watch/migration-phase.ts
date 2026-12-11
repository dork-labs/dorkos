/**
 * The data update at boot: the backup step, then the pending migrations off the
 * main thread, with progress for whoever is watching.
 *
 * On a big data folder the update takes minutes (the backup about 50 s at
 * 6.8 GB, one migration 3-6 min). The backup step is the pre-migration snapshot
 * exactly as the boot has always taken it: `snapshotBeforeMigrations` on this
 * thread and the server's own connection, before any migration, so this thread
 * is blocked for its length and sends no heartbeat meanwhile. Then
 * `@dorkos/db`'s `runDataUpdate` runs the migrations in a worker thread, so
 * this thread stays free to log each step, send a heartbeat every 5 s, and
 * answer signals. Who watches is a hook on a process
 * global, left there before the server is imported: the desktop app's server
 * entry (`apps/desktop/src/server-readiness.ts`) and the CLI
 * (`packages/cli/src/lib/data-update-progress.ts`) each install one. A global
 * rather than an import because both bundle the server separately. With no
 * hook (the dev server) the log lines are all there is.
 *
 * A first start (an empty database) has nothing to back up and nothing worth
 * watching. With a hook it still runs in the worker and reports, marked
 * `firstBoot`, so the desktop's packaged smoke proves the worker and the hook on
 * a fresh home; the watchers stay quiet. With no hook it migrates on this thread.
 *
 * The same hook hears `alive` every few seconds while the server boots
 * (`boot-progress.ts` beside this), with the last boot step it reached. A start
 * with nothing to update still names its last two steps (`boot-step`), so the
 * desktop app can say what a slow start is doing; the CLI prints none of them.
 *
 * @module startup/boot-watch/migration-phase
 */
import {
  DataUpdateFailedError,
  databaseHoldsUserData,
  migrationsFolder as shippedMigrationsFolder,
  pendingMigrationTags,
  runDataUpdate,
  runMigrations,
  snapshotBeforeMigrations,
  type DataUpdateEvent,
  type Db,
  type MigrationPosition,
} from '@dorkos/db';
import { env } from '../../env.js';
import { logger } from '../../lib/logger.js';

/** Where the desktop entry or the CLI leaves its hook. Mirrors their own copies. */
export const DESKTOP_MIGRATION_PHASE = Symbol.for('dorkos.desktop.migrationPhase');

/**
 * The four steps a person sees, in order, by the name the hook is told. The
 * first two are the data update itself: the backup copy, then every pending
 * migration as one step. The last two are the rest of the boot, which on a big
 * install takes minutes too: `check-chats` from the moment the data is updated
 * through the work that reconciles the chats that were open when DorkOS last
 * stopped (agent ids, the session stores and their orphaned asks, the session
 * services), and `start` from there until the server listens.
 */
export const DATA_UPDATE_STEPS = ['backup', 'update', 'check-chats', 'start'] as const;

/** One of {@link DATA_UPDATE_STEPS}. */
export type DataUpdateStep = (typeof DATA_UPDATE_STEPS)[number];

/** The two steps every start runs, update or not: the boot's own. */
export type BootStep = Extract<DataUpdateStep, 'check-chats' | 'start'>;

/**
 * What the hook is told. A data update sends, in order: `start`, step 1 (the
 * backup, on this thread) unless the database is empty, step 2 (the
 * migrations), `in-worker` when a worker took them, heartbeats meanwhile,
 * `updated` once they committed, steps 3 and 4 as the boot reaches them, and
 * `end` once the server listens; or `failed` at whichever step stopped it.
 * A start with nothing to update sends only `boot-step` as it reaches steps 3
 * and 4, and `boot-failed` if it stops in one.
 */
export type MigrationPhaseEvent =
  /** Every few seconds while the server boots (`boot-progress.ts`), with the last step reached. */
  | { phase: 'alive'; step: string }
  /**
   * Before any step. `total` is the number of {@link DATA_UPDATE_STEPS}.
   * `firstBoot`: the database held nothing yet, so there is no backup step and
   * nobody needs to watch (the CLI prints nothing, the desktop shows no window).
   */
  | { phase: 'start'; pending: number; total: number; firstBoot: boolean }
  /**
   * The migrations run in a worker thread, so heartbeats follow. Never sent when
   * they fall back to this thread, whose blocked timers send none until it ends.
   */
  | { phase: 'in-worker' }
  /** As each step starts, 1-based, out of {@link DATA_UPDATE_STEPS}. */
  | { phase: 'step'; step: number; total: number; name: DataUpdateStep }
  /** Every 5 s while the migrations run, from this thread. */
  | { phase: 'heartbeat'; elapsedMs: number }
  /** The migrations committed: the data is updated, and the boot goes on. */
  | { phase: 'updated' }
  /** The server is listening: the whole update is over. */
  | { phase: 'end' }
  /** A start with no data update reached step 3 or 4; there is no count, as nothing else ran. */
  | { phase: 'boot-step'; name: BootStep }
  /** That start stopped in the step it last reached. `error` is the raw message. */
  | { phase: 'boot-failed'; name: BootStep; error: string }
  /**
   * A step failed. `changed`: whether the data had already been updated (a
   * failure in step 3 or 4); before that, everything was rolled back. `error`
   * is the raw message. `migration`: the one that was running, only when the
   * stop came inside one (step 2), for support (Copy details, the CLI's lines);
   * never shown while the update runs.
   */
  | {
      phase: 'failed';
      step: number;
      total: number;
      error: string;
      changed: boolean;
      migration?: MigrationPosition;
    };

/** How often the hook hears that the update is still running. */
export const HEARTBEAT_MS = 5_000;

/** What {@link updateDataOnBoot} needs. */
export interface UpdateDataInput {
  /** The server's open connection. */
  db: Db;
  /** Its file. */
  dbPath: string;
  /** Where the backup copy goes. */
  backupsDir: string;
  /** Where the hook lives; `globalThis` by default. */
  scope?: Record<symbol, unknown>;
  /** The migrations; the ones shipped with this build by default. For tests. */
  migrationsFolder?: string;
}

/**
 * Call the hook. Never throws: a broken hook must not stop a boot.
 *
 * @param hook - The function left on the global, if any.
 * @param event - What to tell it.
 */
function tell(hook: unknown, event: MigrationPhaseEvent): void {
  if (typeof hook !== 'function') return;
  try {
    (hook as (event: MigrationPhaseEvent) => void)(event);
  } catch (error) {
    logger.warn('[DB] the data update could not be reported', {
      phase: event.phase,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * A duration for the log: "12.4s", "6m24s", "1h4m".
 *
 * @param ms - Milliseconds
 */
export function logDuration(ms: number): string {
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const seconds = Math.floor(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h${minutes % 60}m`;
}

/**
 * The test stop step, honoured only in test mode (`DORKOS_TEST_RUNTIME=true`).
 *
 * @param source - Where the settings come from; the parsed environment by default.
 * @returns The step after which the update stops the process, or undefined.
 */
export function testStopAfterStep(
  source: Pick<typeof env, 'DORKOS_TEST_RUNTIME' | 'DORKOS_TEST_MIGRATION_STOP_AFTER_STEP'> = env
): number | undefined {
  const step = source.DORKOS_TEST_MIGRATION_STOP_AFTER_STEP;
  if (step === undefined) return undefined;
  if (source.DORKOS_TEST_RUNTIME) return step;
  logger.warn('[DB] DORKOS_TEST_MIGRATION_STOP_AFTER_STEP is ignored outside test mode');
  return undefined;
}

/**
 * While the update runs, a quit stops the process at once instead of shutting
 * down a server that has not started. `process.exit` would wait for the worker,
 * which cannot stop inside one long SQLite statement, so the process kills
 * itself instead. The update's transaction rolls back (`data-update-kill.test.ts`
 * in `@dorkos/db`), and the next start takes a fresh backup. A signal that lands
 * during the backup step is handled once that step's synchronous copy ends, as
 * before; a copy cut short is only ever a `.partial`, which the next snapshot
 * clears (`backup.ts`).
 *
 * @returns The call that puts the usual signal handling back.
 */
function quitAtOnceOnSignal(): () => void {
  const onSignal = (signal: NodeJS.Signals) => {
    logger.warn(`[DB] data update stopped by ${signal}; it starts over next time`);
    process.kill(process.pid, 'SIGKILL');
  };
  process.prependListener('SIGINT', onSignal);
  process.prependListener('SIGTERM', onSignal);
  return () => {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
  };
}

/**
 * Log one migration's start or end in QA's stable format. A first start's steps
 * go to debug: it runs every migration there is, and none of it is news.
 */
function logStep(event: DataUpdateEvent, firstBoot: boolean): void {
  if (firstBoot) {
    logger.debug(`[DB] migration ${event.step}/${event.total} ${event.name} ${event.type}`);
    return;
  }
  const at = `${event.step}/${event.total} ${event.name}`;
  if (event.type === 'step-start') logger.info(`[DB] migration ${at} started`);
  else logger.info(`[DB] migration ${at} done (${logDuration(event.ms)})`);
}

/**
 * The pre-migration snapshot, exactly as the boot has always taken it: on this
 * thread, on the server's own connection, before any migration. Every boot
 * passes here; it writes a copy only when a migration is pending and the
 * database holds data, and otherwise clears half-written copies and applies
 * retention. Not caught: with no copy, nothing may be migrated.
 *
 * @param input - The database and its backup folder
 * @returns The copy written, or null when none was needed
 */
function snapshotBeforeMigrating(input: UpdateDataInput): string | null {
  const snapshot = snapshotBeforeMigrations(input.db, { dir: input.backupsDir, log: logger });
  if (snapshot) logger.info(`[DB] Snapshot taken before migrating: ${snapshot}`);
  return snapshot;
}

/**
 * The boot's steps 3 and 4 while it runs them, with a hook to tell; null
 * otherwise. `update`: a data update ran this boot (its steps carry a count,
 * and its failure says the data was updated); without one they are `boot-step`s.
 */
let bootSteps: { hook: unknown; update: boolean; name: BootStep } | null = null;

/** Tell the hook a step of {@link DATA_UPDATE_STEPS} started, 1-based. */
function tellStep(hook: unknown, name: DataUpdateStep): number {
  const step = DATA_UPDATE_STEPS.indexOf(name) + 1;
  tell(hook, { phase: 'step', step, total: DATA_UPDATE_STEPS.length, name });
  return step;
}

/** Enter step 3 or 4, telling the hook the way this boot reports them. */
function enterBootStep(hook: unknown, update: boolean, name: BootStep): void {
  bootSteps = { hook, update, name };
  if (update) tellStep(hook, name);
  else tell(hook, { phase: 'boot-step', name });
}

/**
 * Bring the database up to date before anything else uses it.
 *
 * Nothing pending: prune the backup folder, tell a hook that step 3 began
 * (`boot-step`), and return. An empty database with no hook (the dev server):
 * migrate here, quietly. Otherwise: tell the hook,
 * take the backup copy on this thread as step 1 (unless the database is empty),
 * then migrate in a worker as step 2, heartbeat meanwhile, and tell the hook
 * once the data is updated and step 3 begins; the boot reports the rest
 * through {@link dataUpdateSteps}. The desktop app's packaged smoke boots a fresh home
 * and relies on that first start reaching its hook.
 *
 * @param input - The database, its backup folder, and the hook's scope
 * @throws {DataUpdateFailedError} When a step fails; nothing is left changed,
 *   and the boot must stop.
 */
export async function updateDataOnBoot(input: UpdateDataInput): Promise<void> {
  const folder = input.migrationsFolder ?? shippedMigrationsFolder();
  const pending = pendingMigrationTags(input.db.$client, folder);
  const firstBoot = !databaseHoldsUserData(input.db);
  const hook = (input.scope ?? (globalThis as Record<symbol, unknown>))[DESKTOP_MIGRATION_PHASE];
  bootSteps = null;
  if (pending.length === 0 || (firstBoot && typeof hook !== 'function')) {
    snapshotBeforeMigrating(input);
    if (pending.length === 0) {
      if (typeof hook === 'function') enterBootStep(hook, false, 'check-chats');
      return;
    }
    runMigrations(input.db, folder);
    logger.info(`[DB] new database set up (${pending.length} migrations)`);
    return;
  }

  const total = DATA_UPDATE_STEPS.length;
  const startedAt = Date.now();
  let step = 0;
  // Before `start`, so a listener the hook adds then (the CLI's line) runs first.
  const restoreSignals = quitAtOnceOnSignal();
  tell(hook, { phase: 'start', pending: pending.length, total, firstBoot });
  const heartbeat = setInterval(
    () => tell(hook, { phase: 'heartbeat', elapsedMs: Date.now() - startedAt }),
    HEARTBEAT_MS
  );
  try {
    if (firstBoot) {
      // Nothing to protect, so no copy and no step; it still prunes, as ever.
      snapshotBeforeMigrating(input);
    } else {
      step = tellStep(hook, 'backup');
      logger.info('[DB] backup started');
      snapshotBeforeMigrating(input);
      logger.info(`[DB] backup done (${logDuration(Date.now() - startedAt)})`);
    }
    step = tellStep(hook, 'update');
    await runDataUpdate(
      {
        dbPath: input.dbPath,
        migrationsFolder: folder,
        afterBackup: !firstBoot,
        stopAfterStep: testStopAfterStep(),
      },
      (event) => logStep(event, firstBoot),
      {
        warn: (message) => logger.warn(message),
        onWorkerReady: () => tell(hook, { phase: 'in-worker' }),
      }
    );
    const took = logDuration(Date.now() - startedAt);
    if (firstBoot) logger.info(`[DB] new database set up (${pending.length} migrations, ${took})`);
    else logger.info(`[DB] data update done (${took})`);
    tell(hook, { phase: 'updated' });
    enterBootStep(hook, true, 'check-chats');
  } catch (error) {
    step ||= 1;
    // A migration's failure keeps its own number for the log lines above (`migration 3/5`).
    const failure = DataUpdateFailedError.from(step, total, error);
    const { migration } = failure;
    // QA's line keeps its prefix; the migration, when there was one, comes last.
    const at = migration
      ? ` (migration ${migration.index}/${migration.total} ${migration.tag})`
      : '';
    logger.error(`[DB] data update failed at step ${step}/${total}: ${failure.message}${at}`);
    tell(hook, {
      phase: 'failed',
      step,
      total,
      error: failure.message,
      changed: false,
      ...(migration && { migration }),
    });
    throw failure;
  } finally {
    clearInterval(heartbeat);
    restoreSignals();
  }
}

/**
 * Steps 3 and 4, which the boot itself reaches, update or not: whoever watches
 * keeps watching until the server listens, and hears how the boot ended.
 * `startTelemetryExtensionsAndRuntimes` starts step 4, and `boot-progress.ts`
 * finishes or fails the start as it ends. Each call is a no-op when the boot
 * never reached step 3 with a hook to tell (a failed update, the dev server),
 * and after {@link dataUpdateSteps.finished} or {@link dataUpdateSteps.failed}.
 */
export const dataUpdateSteps = {
  /** Step 4: the chats are checked, and the rest of the boot begins. */
  starting(): void {
    if (bootSteps) enterBootStep(bootSteps.hook, bootSteps.update, 'start');
  },
  /** The server is listening: an update this boot ran is over. */
  finished(): void {
    if (bootSteps?.update) tell(bootSteps.hook, { phase: 'end' });
    bootSteps = null;
  },
  /**
   * The boot failed at step 3 or 4: after the data was updated, when an update ran.
   *
   * @param error - What stopped it.
   */
  failed(error: unknown): void {
    if (!bootSteps) return;
    const { hook, update, name } = bootSteps;
    bootSteps = null;
    const message = error instanceof Error ? error.message : String(error);
    if (!update) return tell(hook, { phase: 'boot-failed', name, error: message });
    const step = DATA_UPDATE_STEPS.indexOf(name) + 1;
    const total = DATA_UPDATE_STEPS.length;
    tell(hook, { phase: 'failed', step, total, error: message, changed: true });
  },
};
