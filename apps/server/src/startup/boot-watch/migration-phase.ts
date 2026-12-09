/**
 * Tell the desktop app when a data update (the pre-migration snapshot plus the
 * migrations) starts and ends.
 *
 * Both are synchronous and block this process for minutes on a big data folder:
 * the snapshot copies and scrubs the whole database (about 50 s at 6.8 GB), and
 * one migration measured 3-6 minutes there. The desktop app's boot timers would
 * read that silence as a hung server and kill it, every launch. The desktop
 * entry leaves a hook on a process global (`apps/desktop/src/server-readiness.ts`)
 * and pauses its timers between the two calls. A global rather than an import
 * because the desktop bundles the server separately. Outside the desktop app
 * there is no hook and nothing is read.
 *
 * @module startup/boot-watch/migration-phase
 */
import {
  readMigrationState,
  snapshotBeforeMigrations,
  type Db,
  type SnapshotOptions,
} from '@dorkos/db';
import { logger } from '../../lib/logger.js';

/** Where the desktop entry leaves its hook. Mirrors the desktop's own copy. */
export const DESKTOP_MIGRATION_PHASE = Symbol.for('dorkos.desktop.migrationPhase');

/**
 * What the hook is told. An object, so a later change can add progress fields
 * (a `step` and `total`) without breaking a hook that reads only these.
 *
 * - `start` before the snapshot, `end` once the migrations stop (even on a
 *   throw), each with how many migrations were pending when the update started.
 * - `alive` every few seconds while the server boots (`boot-progress.ts`), with
 *   the last boot step it reached.
 */
export type MigrationPhaseEvent =
  { phase: 'start' | 'end'; pending: number } | { phase: 'alive'; step: string };

/**
 * Call the desktop hook. Never throws: a broken hook must not stop a boot.
 *
 * @param hook - The function the desktop entry left.
 * @param event - What to tell it.
 */
function tell(hook: (event: MigrationPhaseEvent) => void, event: MigrationPhaseEvent): void {
  try {
    hook(event);
  } catch (error) {
    logger.warn('[DB] the desktop app could not be told about the data update', {
      phase: event.phase,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/** Nothing to end: no hook, or no migration pending. */
const NO_PHASE = (): void => {};

/**
 * Tell the desktop app's hook a data update is starting, when one is set and a
 * migration is pending. Never throws.
 *
 * @param db - The database about to be migrated.
 * @param scope - Where the hook lives; `globalThis` by default.
 * @returns The call that tells the hook the update ended. Call it exactly once,
 *   in a `finally` after the migrations. A no-op when nothing was started.
 */
export function beginMigrationPhase(
  db: Db,
  scope: Record<symbol, unknown> = globalThis as Record<symbol, unknown>
): () => void {
  const hook = scope[DESKTOP_MIGRATION_PHASE];
  if (typeof hook !== 'function') return NO_PHASE;
  let pending = 0;
  try {
    pending = readMigrationState(db).pending.length;
  } catch (error) {
    // Not knowing only costs the desktop its pause; the migrations still run.
    logger.warn('[DB] could not count pending migrations', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
  if (pending === 0) return NO_PHASE;
  const announce = hook as (event: MigrationPhaseEvent) => void;
  tell(announce, { phase: 'start', pending });
  let ended = false;
  return () => {
    if (ended) return;
    ended = true;
    tell(announce, { phase: 'end', pending });
  };
}

/**
 * Open the desktop app's data-update phase, then take the pre-migration snapshot
 * inside it, so the snapshot's time is paused too.
 *
 * @param db - The database about to be migrated.
 * @param options - Passed to `snapshotBeforeMigrations` as they are.
 * @param scope - Where the hook lives; `globalThis` by default.
 * @returns The snapshot's path (or `null`), and the call that ends the phase.
 * @throws What `snapshotBeforeMigrations` throws, after ending the phase.
 */
export function snapshotInMigrationPhase(
  db: Db,
  options: SnapshotOptions,
  scope?: Record<symbol, unknown>
): { snapshot: string | null; endMigrationPhase: () => void } {
  const endMigrationPhase = beginMigrationPhase(db, scope);
  try {
    return { snapshot: snapshotBeforeMigrations(db, options), endMigrationPhase };
  } catch (error) {
    endMigrationPhase();
    throw error;
  }
}
