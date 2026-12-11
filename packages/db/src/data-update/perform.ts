/**
 * One data update, start to finish, on its own connection: the backup step,
 * then every pending migration in one transaction, telling the caller as each
 * step starts and ends.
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
import { createDb, type Db } from '../index.js';
import {
  SnapshotFailedError,
  pruneDatabaseSnapshots,
  removeStalePartials,
  snapshotBeforeMigrations,
} from '../backup.js';
import { applyPendingMigrations, readMigrations, selectPending } from '../migration-runner.js';
import { assertRoomForUpdate, NotEnoughDiskSpaceError, type ReadFreeSpace } from './disk-space.js';
import {
  findReusableSnapshot,
  fingerprintDatabase,
  removeOrphanSourceRecords,
  writeSourceRecord,
} from './snapshot-reuse.js';

/** The name the backup step goes by in events and logs. */
export const BACKUP_STEP = 'backup';

/** What the update reports while it runs. Steps are 1-based; the backup is step 1. */
export type DataUpdateEvent =
  | { type: 'step-start'; step: number; total: number; name: string }
  | {
      type: 'step-done';
      step: number;
      total: number;
      name: string;
      ms: number;
      /** The backup step only: the copy it wrote or reused. */
      file?: string;
      /** The backup step only: true when an existing copy already held this state. */
      reused?: boolean;
    }
  | { type: 'log'; level: 'info' | 'warn'; message: string };

/** What to update. Plain data, so it can cross into a worker. */
export interface DataUpdateRequest {
  /** The database file. */
  dbPath: string;
  /** Where the backup copy goes. */
  backupsDir: string;
  /** The folder holding the migrations. */
  migrationsFolder: string;
  /**
   * Take the backup step first. False for a database that holds nothing yet
   * (a first start): there is nothing to protect, and no step for it. True by default.
   */
  backup?: boolean;
  /**
   * Test only: stop the whole process with SIGKILL just after this step starts
   * its work, with no rollback. The caller decides whether it is honoured.
   */
  stopAfterStep?: number;
}

/** How a finished update went. */
export interface DataUpdateResult {
  /** Steps run, the backup included when one was taken. */
  total: number;
  /** The backup copy, written or reused, or null when no backup was asked for. */
  snapshot: string | null;
  /** True when an existing copy was reused. */
  reused: boolean;
}

/**
 * Thrown when an update stops at a step. Everything the update did is rolled
 * back by then: the migrations share one transaction, and the backup step
 * changes nothing in the database.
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

  /**
   * Keep the cause's own message, which is what the person sees.
   *
   * @param step - The step that failed
   * @param total - Steps in the update
   * @param message - The cause's message
   * @param forOperator - Whether the message tells the person what to do
   */
  constructor(step: number, total: number, message: string, forOperator: boolean) {
    super(message);
    this.name = 'DataUpdateFailedError';
    this.step = step;
    this.total = total;
    this.forOperator = forOperator;
  }

  /**
   * Wrap whatever stopped a step.
   *
   * @param step - The step that failed
   * @param total - Steps in the update
   * @param cause - What was thrown
   */
  static from(step: number, total: number, cause: unknown): DataUpdateFailedError {
    if (cause instanceof DataUpdateFailedError) return cause;
    const message = cause instanceof Error ? cause.message : String(cause);
    const forOperator =
      cause instanceof SnapshotFailedError || cause instanceof NotEnoughDiskSpaceError;
    return new DataUpdateFailedError(step, total, message, forOperator);
  }
}

/** Stop the process the hard way, as a crash or a force quit would. */
function stopNow(): never {
  process.kill(process.pid, 'SIGKILL');
  // SIGKILL is not delivered synchronously everywhere; never carry on meanwhile.
  for (;;) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
}

/**
 * The backup step: reuse the newest copy when it holds this exact state, check
 * the disk has room, and otherwise take a new copy with its source record.
 *
 * @param db - The update's own connection
 * @param request - The database, backup folder and migrations
 * @param emit - Where pruning and the like are logged
 * @param readFreeSpace - A free-space reader, for tests
 * @param working - Called once the step has started its work (the test stop hook)
 * @returns The copy, and whether it was reused
 */
function backupStep(
  db: Db,
  request: DataUpdateRequest,
  emit: (event: DataUpdateEvent) => void,
  readFreeSpace: ReadFreeSpace | undefined,
  working: (step: number) => void
): { snapshot: string; reused: boolean } {
  const log = {
    info: (message: string) => emit({ type: 'log', level: 'info', message }),
    warn: (message: string) => emit({ type: 'log', level: 'warn', message }),
  };
  const options = { dir: request.backupsDir, log, migrationsFolder: request.migrationsFolder };
  removeStalePartials(request.backupsDir);
  const source = fingerprintDatabase(db.$client, request.dbPath);
  const reused = source ? findReusableSnapshot(request.backupsDir, source) : null;
  assertRoomForUpdate(request.dbPath, { backup: !reused, readFreeSpace });
  working(1);
  let snapshot: string;
  if (reused) {
    pruneDatabaseSnapshots(options, reused);
    snapshot = reused;
  } else {
    const written = snapshotBeforeMigrations(db, options);
    if (!written) throw new Error('No backup copy was needed, so there is nothing to update.');
    if (source) writeSourceRecord(written, source);
    snapshot = written;
  }
  removeOrphanSourceRecords(request.backupsDir);
  return { snapshot, reused: reused !== null };
}

/**
 * Run one data update.
 *
 * @param request - The database, backup folder and migrations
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
  let step = 1;
  let total = 1;
  let started = Date.now();
  const startStep = (at: number, name: string) => {
    step = at;
    started = Date.now();
    emit({ type: 'step-start', step, total, name });
  };
  const working = (at: number) => {
    if (request.stopAfterStep === at) stopNow();
  };
  try {
    const db = createDb(request.dbPath);
    sqlite = db.$client;
    const pending = selectPending(sqlite, readMigrations(request.migrationsFolder));
    // The backup, when taken, is step 1 and the migrations follow it.
    const withBackup = request.backup !== false;
    const offset = withBackup ? 1 : 0;
    total = pending.length + offset;
    let backup: { snapshot: string; reused: boolean } = { snapshot: '', reused: false };
    if (withBackup) {
      startStep(1, BACKUP_STEP);
      backup = backupStep(db, request, emit, options.readFreeSpace, working);
      emit({
        type: 'step-done',
        step: 1,
        total,
        name: BACKUP_STEP,
        ms: Date.now() - started,
        file: backup.snapshot,
        reused: backup.reused,
      });
    }

    applyPendingMigrations(sqlite, {
      migrationsFolder: request.migrationsFolder,
      onStep: (at, _count, tag) => startStep(at + offset, tag),
      onStepWorking: (at) => working(at + offset),
      onStepDone: (at, _count, tag) =>
        emit({ type: 'step-done', step: at + offset, total, name: tag, ms: Date.now() - started }),
    });
    return {
      total,
      snapshot: withBackup ? backup.snapshot : null,
      reused: backup.reused,
    };
  } catch (error) {
    throw DataUpdateFailedError.from(step, total, error);
  } finally {
    sqlite?.close();
  }
}
