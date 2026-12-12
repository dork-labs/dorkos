/**
 * One data update's migrations, start to finish, on their own connection: every
 * pending migration in one transaction, telling the caller as each step starts
 * and ends.
 *
 * The backup copy is not taken here. The caller takes it first, on its own
 * thread and its own connection, with `snapshotBeforeMigrations` (`backup.ts`),
 * and counts it as step 1 (`afterBackup`); the migrations are numbered after it.
 *
 * Synchronous, so it is meant to run in a worker thread (`worker.ts`, started by
 * `run.ts`); `run.ts` also calls it in-thread when no worker can start. Its own
 * connection is opened through `createDb`, so it carries every pragma the
 * server's connection does (WAL, busy timeout, foreign keys, recursive
 * triggers, secure delete); triggers and foreign-key actions fire during a
 * migration exactly as they would on the main connection.
 *
 * @module data-update/perform
 */
import type BetterSqlite3 from 'better-sqlite3';
import { createDb } from '../index.js';
import { SnapshotFailedError } from '../backup.js';
import { applyPendingMigrations, readMigrations, selectPending } from '../migration-runner.js';
import { assertRoomForUpdate, NotEnoughDiskSpaceError, type ReadFreeSpace } from './disk-space.js';

/** The name the backup step goes by in events and logs. */
export const BACKUP_STEP = 'backup';

/**
 * One migration's place among the pending ones, for support: "Migration 12 of
 * 40 (0042_agent_ids)". Counted without the backup step, unlike `step`.
 */
export interface MigrationPosition {
  /** The migration, 1-based among the pending ones. */
  index: number;
  /** How many migrations were pending. */
  total: number;
  /** Its journal tag, such as `0042_agent_ids`. */
  tag: string;
}

/** What the update reports while it runs. Steps are 1-based; the backup, when taken, is step 1. */
export type DataUpdateEvent =
  | {
      type: 'step-start';
      step: number;
      total: number;
      name: string;
      /** The same migration, counted among the pending ones only. */
      migration: MigrationPosition;
    }
  | { type: 'step-done'; step: number; total: number; name: string; ms: number };

/** What to update. Plain data, so it can cross into a worker. */
export interface DataUpdateRequest {
  /** The database file. */
  dbPath: string;
  /** The folder holding the migrations. */
  migrationsFolder: string;
  /**
   * True when the caller took the backup copy as step 1, so the migrations are
   * steps 2 onwards and the disk is checked for room first. False for a
   * database that holds nothing yet (a first start): there is nothing to
   * protect and no step for it.
   */
  afterBackup?: boolean;
  /**
   * Test only: stop the whole process with SIGKILL just after this step starts
   * its work, with no rollback. The caller decides whether it is honoured.
   */
  stopAfterStep?: number;
}

/** How a finished update went. */
export interface DataUpdateResult {
  /** Steps in the update, the backup included when the caller took one. */
  total: number;
}

/**
 * Thrown when an update stops at a step. Everything the migrations did is
 * rolled back by then: they share one transaction.
 */
export class DataUpdateFailedError extends Error {
  /** The step that failed, 1-based. */
  readonly step: number;
  /** Steps in the update. */
  readonly total: number;
  /**
   * True when the message is an instruction for the person (free up space, fix
   * the backup folder) rather than a fault to report.
   */
  readonly forOperator: boolean;
  /** The migration that was running, when the stop came inside one; for support only. */
  readonly migration?: MigrationPosition;

  /**
   * Keep the cause's own message, which is what the person sees.
   *
   * @param step - The step that failed
   * @param total - Steps in the update
   * @param message - The cause's message
   * @param forOperator - Whether the message tells the person what to do
   * @param migration - The migration that was running, when known
   */
  constructor(
    step: number,
    total: number,
    message: string,
    forOperator: boolean,
    migration?: MigrationPosition
  ) {
    super(message);
    this.name = 'DataUpdateFailedError';
    this.step = step;
    this.total = total;
    this.forOperator = forOperator;
    if (migration) this.migration = migration;
  }

  /**
   * Wrap whatever stopped a step.
   *
   * @param step - The step that failed
   * @param total - Steps in the update
   * @param cause - What was thrown
   * @param migration - The migration that was running, when known
   */
  static from(
    step: number,
    total: number,
    cause: unknown,
    migration?: MigrationPosition
  ): DataUpdateFailedError {
    if (cause instanceof DataUpdateFailedError) return cause;
    const message = cause instanceof Error ? cause.message : String(cause);
    const forOperator =
      cause instanceof SnapshotFailedError || cause instanceof NotEnoughDiskSpaceError;
    return new DataUpdateFailedError(step, total, message, forOperator, migration);
  }
}

/** Stop the process the hard way, as a crash or a force quit would. */
function stopNow(): never {
  process.kill(process.pid, 'SIGKILL');
  // SIGKILL is not delivered synchronously everywhere; never carry on meanwhile.
  for (;;) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
}

/**
 * Run one data update's migrations.
 *
 * @param request - The database and migrations, and whether a backup step came first
 * @param emit - Told as each step starts and ends, and of anything worth logging
 * @param options - A free-space reader, for tests
 * @returns How it went
 * @throws {DataUpdateFailedError} When a step fails; nothing is left changed.
 */
export function performDataUpdate(
  request: DataUpdateRequest,
  emit: (event: DataUpdateEvent) => void,
  options: { readFreeSpace?: ReadFreeSpace } = {}
): DataUpdateResult {
  let sqlite: BetterSqlite3.Database | undefined;
  // The backup, when the caller took one, is step 1 and the migrations follow it.
  const offset = request.afterBackup ? 1 : 0;
  let step = offset + 1;
  let total = offset + 1;
  let started = Date.now();
  // The migration under way, between its start and its end; none outside one.
  let running: MigrationPosition | undefined;
  try {
    const db = createDb(request.dbPath);
    sqlite = db.$client;
    const pending = selectPending(sqlite, readMigrations(request.migrationsFolder));
    total = pending.length + offset;
    if (request.afterBackup) {
      assertRoomForUpdate(request.dbPath, { readFreeSpace: options.readFreeSpace });
    }
    applyPendingMigrations(sqlite, {
      migrationsFolder: request.migrationsFolder,
      onStep: (at, count, tag) => {
        step = at + offset;
        started = Date.now();
        running = { index: at, total: count, tag };
        emit({ type: 'step-start', step, total, name: tag, migration: running });
      },
      onStepWorking: (at) => {
        if (request.stopAfterStep === at + offset) stopNow();
      },
      onStepDone: (at, _count, tag) => {
        running = undefined;
        emit({ type: 'step-done', step: at + offset, total, name: tag, ms: Date.now() - started });
      },
    });
    return { total };
  } catch (error) {
    throw DataUpdateFailedError.from(step, total, error, running);
  } finally {
    sqlite?.close();
  }
}
