/**
 * DorkOS's own migration runner: Drizzle's `migrate()` for SQLite, step by step.
 *
 * Drizzle applies every pending migration in one call and says nothing until it
 * returns, which on a big install is minutes of silence (DOR data-update
 * progress). This runner does the same work with the same bookkeeping, and
 * calls back as each migration starts, so a caller can show progress.
 *
 * **Bookkeeping-identical to `SQLiteSyncDialect.migrate` (drizzle-orm 0.45).**
 * The ledger table is created with Drizzle's exact statement, outside the
 * transaction; the newest row by `created_at` is read the same way; a
 * migration is pending when there is no row or `Number(created_at)` is below
 * its folder timestamp; every pending migration runs inside ONE
 * `BEGIN`...`COMMIT`, rolled back whole on any error; and each one adds the
 * same `(hash, created_at)` row. `migration-runner.test.ts` runs both on the
 * same databases and compares schema, ledger and rows.
 *
 * One consequence carried over on purpose: a migration's own
 * `PRAGMA foreign_keys=OFF` does nothing inside the transaction, exactly as
 * under Drizzle, so a table rebuild runs with foreign keys still enforced.
 *
 * @module migration-runner
 */
import fs from 'node:fs';
import path from 'node:path';
import type BetterSqlite3 from 'better-sqlite3';
import { readMigrationFiles, type MigrationMeta } from 'drizzle-orm/migrator';

/** Drizzle's ledger of applied migrations. */
const LEDGER = '__drizzle_migrations';

/**
 * Drizzle's ledger statement, character for character, whitespace included:
 * SQLite keeps the text in `sqlite_master`, so any difference would show there.
 */
const CREATE_LEDGER = `
\t\t\tCREATE TABLE IF NOT EXISTS "${LEDGER}" (
\t\t\t\tid SERIAL PRIMARY KEY,
\t\t\t\thash text NOT NULL,
\t\t\t\tcreated_at numeric
\t\t\t)
\t\t`;

/** One migration from the folder, with the tag its journal gives it. */
export interface PendingMigration extends MigrationMeta {
  /** The journal tag, such as `0241_room_files`. */
  tag: string;
}

/** Called as each pending migration starts: 1-based, out of how many are pending. */
export type MigrationStepListener = (step: number, total: number, tag: string) => void;

/** Options for {@link applyPendingMigrations}. */
export interface ApplyMigrationsOptions {
  /** The folder holding `meta/_journal.json` and the `.sql` files. */
  migrationsFolder: string;
  /** Told as each migration starts, before its first statement. */
  onStep?: MigrationStepListener;
  /** Told once each migration's first statement has run, inside the transaction. */
  onStepWorking?: (step: number) => void;
  /** Told as each migration finishes, still inside the transaction. */
  onStepDone?: MigrationStepListener;
}

/**
 * Every migration in the folder, in journal order, each with its tag.
 *
 * `readMigrationFiles` reads the journal in order and drops the tag; the tags
 * come from the same journal, so the two lists line up entry for entry.
 *
 * @param migrationsFolder - The folder holding `meta/_journal.json`.
 */
export function readMigrations(migrationsFolder: string): PendingMigration[] {
  const files = readMigrationFiles({ migrationsFolder });
  const journal = JSON.parse(
    fs.readFileSync(path.join(migrationsFolder, 'meta', '_journal.json'), 'utf8')
  ) as { entries: Array<{ tag: string }> };
  return files.map((file, index) => ({ ...file, tag: journal.entries[index].tag }));
}

/**
 * The migrations this database still owes, decided exactly as Drizzle decides.
 * Reads only: a missing ledger means everything is owed, which is what Drizzle
 * concludes after creating it empty.
 *
 * @param sqlite - The connection to migrate.
 * @param migrations - Every migration in the folder, from {@link readMigrations}.
 */
export function selectPending(
  sqlite: BetterSqlite3.Database,
  migrations: PendingMigration[]
): PendingMigration[] {
  const ledger = sqlite
    .prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`)
    .get(LEDGER);
  const last = ledger
    ? (sqlite
        .prepare(`SELECT id, hash, created_at FROM "${LEDGER}" ORDER BY created_at DESC LIMIT 1`)
        .raw()
        .get() as [unknown, unknown, unknown] | undefined)
    : undefined;
  return migrations.filter((one) => !last || Number(last[2]) < one.folderMillis);
}

/**
 * Tags of the migrations this database still owes, in order, without applying any.
 *
 * @param sqlite - The connection to read.
 * @param migrationsFolder - The folder holding `meta/_journal.json`.
 */
export function pendingMigrationTags(
  sqlite: BetterSqlite3.Database,
  migrationsFolder: string
): string[] {
  return selectPending(sqlite, readMigrations(migrationsFolder)).map((one) => one.tag);
}

/**
 * Apply every pending migration in one transaction, calling back as each starts.
 *
 * @param sqlite - The connection to migrate.
 * @param options - The folder, and the listeners.
 * @returns The tags applied, in order.
 * @throws The failing statement's error, after rolling every migration back.
 */
export function applyPendingMigrations(
  sqlite: BetterSqlite3.Database,
  options: ApplyMigrationsOptions
): string[] {
  // Created before deciding and outside the transaction, as Drizzle does.
  sqlite.prepare(CREATE_LEDGER).run();
  const pending = selectPending(sqlite, readMigrations(options.migrationsFolder));
  const record = sqlite.prepare(`INSERT INTO "${LEDGER}" ("hash", "created_at") VALUES(?, ?)`);
  sqlite.prepare('BEGIN').run();
  try {
    pending.forEach((migration, index) => {
      const step = index + 1;
      options.onStep?.(step, pending.length, migration.tag);
      migration.sql.forEach((statement, at) => {
        sqlite.prepare(statement).run();
        if (at === 0) options.onStepWorking?.(step);
      });
      record.run(migration.hash, migration.folderMillis);
      options.onStepDone?.(step, pending.length, migration.tag);
    });
    sqlite.prepare('COMMIT').run();
  } catch (error) {
    // Some errors (a full disk, for one) end the transaction themselves, and a
    // ROLLBACK then would throw over the error that names the cause.
    if (sqlite.inTransaction) sqlite.prepare('ROLLBACK').run();
    throw error;
  }
  return pending.map((migration) => migration.tag);
}
