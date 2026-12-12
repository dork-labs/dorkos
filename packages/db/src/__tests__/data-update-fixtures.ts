/**
 * Made-up databases for the data-update tests: an install one migration behind
 * a small three-migration folder, with a few rows in it.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDb } from '../index.js';
import { applyPendingMigrations } from '../migration-runner.js';

/** Three migrations: a `people` table, a slow fill (step 2 of an update), a new column. */
export const FIXTURE_MIGRATIONS = fileURLToPath(
  new URL('./fixtures/data-update-migrations', import.meta.url)
);

/** The made-up rows every older database starts with. */
export const PEOPLE = [
  { id: 1, name: 'Ada Example' },
  { id: 2, name: 'Bo Sample' },
  { id: 3, name: 'Cy Placeholder' },
];

/** How to shape a copy of the fixture migrations. */
export interface FolderShape {
  /** Keep only this many journal entries. */
  keep?: number;
  /** Replace the slow step with a quick one. */
  quick?: boolean;
  /** Make the last migration fail. */
  failLast?: boolean;
}

/**
 * A copy of the fixture migrations, shaped for one test.
 *
 * @param dir - Where to put it
 * @param shape - What to change
 */
export function migrationsCopy(dir: string, shape: FolderShape = {}): string {
  const folder = fs.mkdtempSync(path.join(dir, 'migrations-'));
  fs.cpSync(FIXTURE_MIGRATIONS, folder, { recursive: true });
  const journalPath = path.join(folder, 'meta', '_journal.json');
  const journal = JSON.parse(fs.readFileSync(journalPath, 'utf8')) as { entries: unknown[] };
  if (shape.keep !== undefined) journal.entries = journal.entries.slice(0, shape.keep);
  fs.writeFileSync(journalPath, JSON.stringify(journal));
  if (shape.quick) {
    fs.writeFileSync(
      path.join(folder, '0001_slow_fill.sql'),
      'CREATE TABLE `filler` (`n` integer NOT NULL, `pad` text);'
    );
  }
  if (shape.failLast) {
    fs.writeFileSync(path.join(folder, '0002_people_note.sql'), 'SELECT * FROM `no_such_table`;');
  }
  return folder;
}

/** A temporary folder, recorded in `dirs` for the test's cleanup. */
export function tempDir(dirs: string[]): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'data-update-'));
  dirs.push(dir);
  return dir;
}

/**
 * An install one migration in, holding {@link PEOPLE}, with its backup folder.
 *
 * @param dir - A temporary folder for it
 */
export function olderDatabase(dir: string): { dbPath: string; backupsDir: string } {
  const dbPath = path.join(dir, 'dork.db');
  const db = createDb(dbPath);
  applyPendingMigrations(db.$client, { migrationsFolder: migrationsCopy(dir, { keep: 1 }) });
  const insert = db.$client.prepare('INSERT INTO people (id, name) VALUES (?, ?)');
  for (const person of PEOPLE) insert.run(person.id, person.name);
  db.$client.close();
  return { dbPath, backupsDir: path.join(dir, 'backups') };
}

/** The pre-migration copies in a backup folder, oldest first. */
export function preMigrationCopies(backupsDir: string): string[] {
  if (!fs.existsSync(backupsDir)) return [];
  return fs
    .readdirSync(backupsDir)
    .filter((name) => /^dork-auto-.*-pre-.*\.db$/.test(name))
    .sort();
}
