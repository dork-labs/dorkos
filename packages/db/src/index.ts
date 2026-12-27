/**
 * @dorkos/db — Unified Drizzle ORM database for DorkOS.
 *
 * Provides `createDb()` to open/create the SQLite database, `runMigrations()`
 * to apply pending migrations at startup, and re-exports all schema tables
 * and inferred types.
 *
 * @module db
 */
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import * as schema from './schema/index.js';
import { migrationsFolder } from './migrations-folder.js';
import { applyPendingMigrations } from './migration-runner.js';

/**
 * Thrown when the database at a path exists but will not open.
 *
 * **DorkOS never recovers from this by itself.** It does not rename the file, it
 * does not recreate an empty one beside it, and it does not attempt a repair.
 * `dork.db` holds the only copy of every room, DM and thread conversation, and a
 * database that will not open is far more often a volume that has not mounted
 * yet, a half-finished copy, or a path typo than it is a lost cause — all three
 * of which a helpful auto-recovery would turn into real, permanent data loss by
 * starting fresh over the top. So boot stops here, loudly, with the file exactly
 * as it was found, and a person decides what happens next.
 */
export class DatabaseOpenError extends Error {
  /** Absolute path of the database that could not be opened. */
  readonly dbPath: string;

  /**
   * Build the operator-facing message: what failed, and what DorkOS did not do
   * about it.
   *
   * @param dbPath - Path that failed to open
   * @param cause - The underlying SQLite or filesystem error
   */
  constructor(dbPath: string, cause: unknown) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    super(
      `Could not open the DorkOS database at ${dbPath}: ${detail}\n` +
        'Your data has not been touched — DorkOS never recreates, renames or repairs a ' +
        'database it cannot open. Restore the newest snapshot from the "backups" folder ' +
        'beside it, or move the file aside yourself if you accept losing what it holds, ' +
        'then start DorkOS again.',
      { cause }
    );
    this.name = 'DatabaseOpenError';
    this.dbPath = dbPath;
  }
}

/**
 * Opens (or creates) the DorkOS SQLite database at the given path.
 * Applies WAL mode, NORMAL sync, 5s busy timeout, foreign key enforcement, and
 * recursive triggers.
 *
 * A path that does not exist yet is created — that is how every install gets its
 * first database. A path that exists but does not open is a
 * {@link DatabaseOpenError} and nothing else: see that class for why this
 * function has no recovery branch.
 *
 * @param dbPath - Absolute path to the database file, or ':memory:' for tests
 * @throws {DatabaseOpenError} When the file cannot be opened or configured.
 */
export function createDb(dbPath: string) {
  let sqlite: Database.Database;
  try {
    sqlite = new Database(dbPath);
  } catch (err) {
    throw new DatabaseOpenError(dbPath, err);
  }

  try {
    return configureAndWrap(sqlite);
  } catch (err) {
    // better-sqlite3 opens lazily, so a file that is not a database gets past
    // the constructor and fails on the first pragma instead. Close the handle we
    // opened; leave the file alone.
    sqlite.close();
    throw new DatabaseOpenError(dbPath, err);
  }
}

/**
 * Opens an in-memory database from a serialized image, configured exactly as
 * {@link createDb} configures a connection.
 *
 * For test fixtures that migrate one database and copy it, rather than replay
 * every migration per test (`createTestDb` in `@dorkos/test-utils`). The image
 * is copied into the new connection, so writes never reach the image or any
 * other copy. Pragmas are per-connection and are not in the image, which is why
 * this shares `createDb`'s configuration step instead of opening the image
 * itself.
 *
 * @param image - Bytes from `Database#serialize()` of a database opened through `createDb`
 */
export function createDbFromImage(image: Buffer) {
  return configureAndWrap(new Database(image));
}

/**
 * The size the WAL file is trimmed back to after a checkpoint.
 *
 * SQLite checkpoints on its own every 1,000 pages (about 4 MB at the default page size), so
 * ordinary use rarely comes near 64 MB and rarely pays to regrow the file; a long read that holds
 * off checkpoints is the usual exception. A large write, such as a migration, goes past it, and
 * that is the case this limit exists to clean up after.
 */
const WAL_SIZE_LIMIT_BYTES = 64 * 1024 * 1024;

/** Apply the house pragmas to an open connection and wrap it in Drizzle. */
function configureAndWrap(sqlite: Database.Database) {
  sqlite.pragma('journal_mode = WAL');
  // Without a limit, the WAL file never shrinks: SQLite reuses it from the start after a
  // checkpoint but keeps it at its largest size ever. One migration on a 4.7 GB database left
  // `dork.db-wal` at 1.9 GB for good. With a limit, the next write after a checkpoint trims it.
  sqlite.pragma(`journal_size_limit = ${WAL_SIZE_LIMIT_BYTES}`);
  sqlite.pragma('synchronous = NORMAL');
  sqlite.pragma('busy_timeout = 5000');
  sqlite.pragma('foreign_keys = ON');
  // WITHOUT THIS, `INSERT OR REPLACE` SILENTLY CORRUPTS THE MESSAGE-SEARCH INDEX.
  //
  // SQLite fires a table's DELETE triggers for rows that REPLACE conflict
  // resolution removes ONLY when recursive_triggers is on. It defaults to OFF,
  // and OFF was measured here (`PRAGMA recursive_triggers` returned 0 before
  // this line existed). So a REPLACE onto `messages` dropped the old row
  // without ever running `messages_fts_ad`, leaving the FTS5 index holding
  // terms for text that no longer exists anywhere.
  //
  // What made it worth a pragma rather than a rule is that NOTHING REPORTS IT.
  // Measured on the migrated database, after one REPLACE: `MATCH 'dog'` returns
  // a hit for the deleted text, `bm25()` scores it without complaint, and BOTH
  // integrity checks — `PRAGMA integrity_check` and FTS5's own
  // `INSERT INTO messages_fts(messages_fts) VALUES('integrity-check')` — report
  // `ok`. Only `snippet()` fails, with `database disk image is malformed`. A
  // convention would have to be obeyed by every future writer to hold; this
  // holds by itself.
  //
  // Safe to turn on for THIS database, and the reason is structural rather than
  // a headcount. The three message-search triggers in migration 0037 write; the
  // only others, the two `todos` guards from the To-dos rebuild
  // (DOR-3088), write nothing and only RAISE. But "there are few triggers" is
  // not the argument, because
  // extensions may declare their own: a manifest migration is the one place
  // third-party `CREATE TRIGGER` is allowed
  // (`packages/extension-api/src/manifest-schema.ts`). Those live in a separate
  // `store.db` on a separate connection opened by `openExtensionDb`, which
  // deliberately does NOT set this pragma and says so. So no trigger this
  // pragma can reach is one DorkOS did not write.
  //
  // The rest follows: none of the three message-search triggers writes to a
  // table carrying triggers, and the two guards write nothing, so none can recurse, and SQLite defines foreign key actions as unaffected by
  // this pragma.
  //
  // It is per-connection, so it protects connections opened through here and no
  // others. Anything writing `messages` must come through `createDb`.
  sqlite.pragma('recursive_triggers = ON');
  // Deleted content is overwritten with zeros, not left in the file for a later write to cover.
  //
  // A Community message that was deleted, removed by a moderator or a host, or erased with its
  // author has to leave this machine's copy too (specs/community-member-erasure task 2.1), and a
  // row update or delete alone only unlinks the old bytes. Replacing them at that moment is not
  // enough either: SQLite also leaves old bytes behind whenever it reorganizes a page — a leaf
  // split into an interior page keeps its former cells in the unused area — and that happens on
  // ordinary writes long before anyone asks for a deletion. Only a connection that zeroes as it
  // goes never leaves such remnants, so it is on for every write rather than for the sync.
  // It costs extra writes only where pages are freed, which on this mostly-append database is
  // rare; it is the default on several platforms' own SQLite builds.
  sqlite.pragma('secure_delete = ON');
  return drizzle(sqlite, { schema });
}

/**
 * Applies all pending Drizzle migrations synchronously, on this connection.
 * Safe to call before server.listen() — no async required.
 *
 * Runs through DorkOS's own runner (`./migration-runner.ts`), which keeps
 * Drizzle's bookkeeping exactly. The server's boot uses `runDataUpdate`
 * instead, which migrates off the main thread after the snapshot.
 *
 * Take a snapshot first: `snapshotBeforeMigrations` (in `./backup.ts`) is the
 * only thing standing between a migration that succeeds wrongly and the loss of
 * every conversation the database holds.
 *
 * @param db - Drizzle database instance from createDb()
 * @param folder - The migrations; the ones shipped with this build by default
 */
export function runMigrations(
  db: ReturnType<typeof createDb>,
  folder: string = migrationsFolder()
): void {
  applyPendingMigrations(db.$client, { migrationsFolder: folder });
}

/** The Drizzle DB instance type. Use as the parameter type for all stores. */
export type Db = ReturnType<typeof createDb>;

/**
 * The transaction handle `Db.transaction()` hands its callback.
 *
 * A store method that must sometimes be atomic with a write another store
 * makes — the bridge store's external-ref write landing in the same
 * transaction as `RoomStore.appendEntry`, for instance — takes one of these as
 * an optional parameter and runs its statements against it when the caller
 * supplies one.
 *
 * **What this buys is explicitness, not atomicity — `@dorkos/db` is a single
 * `better-sqlite3` connection, so atomicity already holds without it.**
 * `better-sqlite3`'s `transaction()` wraps a synchronous callback between
 * `BEGIN`/`COMMIT` on that one connection; because everything here runs
 * synchronously and single-threaded, a plain `this.db.insert(...).run()`
 * called from inside another method's `db.transaction(...)` callback lands in
 * the SAME open transaction whether or not it was handed the `tx` argument —
 * there is only one connection for it to run against. Passing `tx` explicitly
 * is what makes a method's participation in a caller's transaction reviewable
 * at the call site rather than an accident of call order, and it is the seam
 * that would start MATTERING for atomicity the day `@dorkos/db` stops being
 * one connection (a pool, a second writer, an async driver) — a change this
 * type does not have to be revisited for.
 */
export type DbTransaction = Parameters<Parameters<Db['transaction']>[0]>[0];

// Re-export all schema tables and inferred types
export * from './schema/index.js';

// Every column that can hold an agent id, and the move of one agent's rows (DOR-5604).
export {
  AGENT_ID_REKEY,
  AGENT_ID_KEPT,
  AGENT_ID_MOVED_BY_SERVER,
  rekeyAgentRows,
  type AgentIdColumn,
  type AgentIdTable,
  type KeptAgentIdColumn,
} from './agent-id-columns.js';

// Snapshots — the pre-migration and daily safety nets under this database, and
// the primitives an extension's own migrator reuses.
export {
  snapshotSqlite,
  snapshotSqliteInSteps,
  pruneSnapshots,
  readMigrationState,
  databaseHoldsUserData,
  snapshotBeforeMigrations,
  snapshotDaily,
  takeDailySnapshot,
  type SnapshotLog,
  snapshotBeforeExtensionMigration,
  SnapshotFailedError,
  SNAPSHOT_RETENTION,
} from './backup.js';
export type { MigrationState, SnapshotOptions } from './backup.js';
export {
  clearKeptSnapshotDetails,
  CLEARED_CARD_DETAIL,
  SETUP_CARD_CAPABILITY_IDS,
} from './snapshot-scrub.js';

// The data update at boot: after the caller's `snapshotBeforeMigrations`, every
// pending migration in one transaction, in a worker thread, step by step.
export { runDataUpdate, DATA_UPDATE_WORKER_FILE } from './data-update/run.js';
export { pendingMigrationTags } from './migration-runner.js';
export {
  BACKUP_STEP,
  DataUpdateFailedError,
  type DataUpdateEvent,
  type DataUpdateRequest,
  type DataUpdateResult,
  type MigrationPosition,
} from './data-update/perform.js';
export { NotEnoughDiskSpaceError } from './data-update/disk-space.js';
export { migrationsFolder } from './migrations-folder.js';

// The person's view of the backup folder: list, and remove or move older copies (DOR-4253).
export {
  listBackupCopies,
  removeOlderBackupCopy,
  moveOlderBackupCopy,
  type BackupCopy,
  type BackupCopyKind,
  type BackupCopyList,
  type BackupCopyRefusal,
  type BackupMoveRefusal,
  type BackupMoveResult,
} from './backup-copies.js';

// Re-export the percentile-extension feature probe (DOR-166) — shared by any
// store that aggregates with `percentile_cont()` so a build predating
// better-sqlite3 12.10 degrades to `NULL` instead of throwing.
// (`resetPercentileSupportCache` is deliberately not re-exported: it's a
// test-only helper whose sole consumer imports the module directly.)
export { hasPercentileSupport } from './sql-features.js';
export { chunked, SQL_IN_CHUNK } from './sql-chunks.js';

// Re-export commonly used Drizzle query helpers so consumers share the same
// drizzle-orm instance as @dorkos/db (avoids duplicate-package type conflicts).
export {
  eq,
  ne,
  and,
  gt,
  gte,
  lt,
  lte,
  asc,
  desc,
  sql,
  count,
  avg,
  sum,
  max,
  inArray,
  notInArray,
  isNull,
  isNotNull,
  like,
  or,
} from 'drizzle-orm';

// The type a `sql` fragment has, for stores that build one column's UPDATE
// expression (rather than a plain value) and need to name its type. Re-exported
// here for the same reason as the helpers above: one drizzle-orm instance.
export type { SQL } from 'drizzle-orm';

// Self-joins need a second name for the same table — the cross-room thread
// aggregation joins `room_entries` to itself to reach each reply's root.
export { alias } from 'drizzle-orm/sqlite-core';
