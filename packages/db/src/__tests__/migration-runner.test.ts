/**
 * DorkOS's migration runner leaves a database exactly as Drizzle's `migrate()`
 * does: the same schema text, the same ledger rows, the same data. Both run on
 * real files, from empty and from an older migration whose remaining tail holds
 * table rebuilds.
 */
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { createDb, type Db } from '../index.js';
import { migrationsFolder } from '../migrations-folder.js';
import { applyPendingMigrations, readMigrations } from '../migration-runner.js';

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'migration-runner-'));
  tempDirs.push(dir);
  return dir;
}

/** Everything a migration can leave behind: schema text, ledger, and every row. */
function picture(db: Db) {
  const sqlite = db.$client;
  const schema = sqlite
    .prepare(`SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name`)
    .all() as Array<{ type: string; name: string }>;
  const ledger = sqlite
    .prepare('SELECT id, hash, created_at FROM __drizzle_migrations ORDER BY created_at')
    .all();
  const rows: Record<string, string[]> = {};
  for (const { name } of schema.filter((one) => one.type === 'table')) {
    if (name.startsWith('sqlite_') || name.includes('_fts')) continue;
    rows[name] = (sqlite.prepare(`SELECT * FROM "${name}"`).all() as unknown[])
      .map((row) => JSON.stringify(row))
      .sort();
  }
  return { schema, ledger, rows };
}

/** A copy of the real migrations folder whose journal stops after `keep` entries. */
function truncatedFolder(keep: number): string {
  const dir = path.join(tempDir(), 'drizzle');
  fs.cpSync(migrationsFolder(), dir, { recursive: true });
  const journalPath = path.join(dir, 'meta', '_journal.json');
  const journal = JSON.parse(fs.readFileSync(journalPath, 'utf8')) as { entries: unknown[] };
  journal.entries = journal.entries.slice(0, keep);
  fs.writeFileSync(journalPath, JSON.stringify(journal));
  return dir;
}

describe('applyPendingMigrations', () => {
  it('builds a fresh database exactly as Drizzle does', () => {
    const dir = tempDir();
    const theirs = createDb(path.join(dir, 'drizzle.db'));
    const ours = createDb(path.join(dir, 'ours.db'));

    migrate(theirs, { migrationsFolder: migrationsFolder() });
    const applied = applyPendingMigrations(ours.$client, { migrationsFolder: migrationsFolder() });

    expect(applied).toEqual(readMigrations(migrationsFolder()).map((one) => one.tag));
    expect(picture(ours)).toEqual(picture(theirs));
    expect(ours.$client.pragma('foreign_key_check')).toEqual([]);
  });

  it('finishes an older database exactly as Drizzle does, rebuilds included', () => {
    const all = readMigrations(migrationsFolder());
    // Start three table rebuilds before the end, so the tail runs them.
    const rebuilds = all
      .map((one, index) => ({ index, rebuild: one.sql[0]?.includes('PRAGMA foreign_keys=OFF') }))
      .filter((one) => one.rebuild);
    expect(rebuilds.length).toBeGreaterThanOrEqual(3);
    const keep = rebuilds.at(-3)!.index;
    const dir = tempDir();
    const base = createDb(path.join(dir, 'base.db'));
    migrate(base, { migrationsFolder: truncatedFolder(keep) });
    base.$client.close();
    fs.copyFileSync(path.join(dir, 'base.db'), path.join(dir, 'drizzle.db'));
    fs.copyFileSync(path.join(dir, 'base.db'), path.join(dir, 'ours.db'));
    const theirs = createDb(path.join(dir, 'drizzle.db'));
    const ours = createDb(path.join(dir, 'ours.db'));
    const ledgerBefore = ours.$client
      .prepare('SELECT count(*) AS n FROM __drizzle_migrations')
      .get();
    expect(ledgerBefore).toEqual({ n: keep });

    // A rebuild's leading `PRAGMA foreign_keys=OFF` does nothing inside the
    // transaction, for both runners: SQLite ignores it there.
    const enforcedDuringRebuilds: number[] = [];
    const steps: string[] = [];
    migrate(theirs, { migrationsFolder: migrationsFolder() });
    applyPendingMigrations(ours.$client, {
      migrationsFolder: migrationsFolder(),
      onStep: (step, total, tag) => steps.push(`${step}/${total} ${tag}`),
      onStepWorking: (step) => {
        if (all[keep + step - 1]!.sql[0]!.includes('PRAGMA foreign_keys=OFF')) {
          enforcedDuringRebuilds.push(
            ours.$client.pragma('foreign_keys', { simple: true }) as number
          );
        }
      },
    });

    expect(steps).toEqual(
      all.slice(keep).map((one, index) => `${index + 1}/${all.length - keep} ${one.tag}`)
    );
    expect(enforcedDuringRebuilds.length).toBeGreaterThanOrEqual(3);
    expect(new Set(enforcedDuringRebuilds)).toEqual(new Set([1]));
    expect(picture(ours)).toEqual(picture(theirs));
    expect(ours.$client.pragma('foreign_key_check')).toEqual([]);
    expect(theirs.$client.pragma('foreign_key_check')).toEqual([]);
  });

  it('rolls every migration back when one fails, leaving the ledger as it was', () => {
    const dir = tempDir();
    const folder = truncatedFolder(3);
    const journalPath = path.join(folder, 'meta', '_journal.json');
    const journal = JSON.parse(fs.readFileSync(journalPath, 'utf8')) as {
      entries: Array<{ idx: number; when: number; tag: string; breakpoints: boolean }>;
    };
    journal.entries.push({
      idx: 3,
      when: journal.entries[2]!.when + 1,
      tag: '9999_made_up_failure',
      breakpoints: true,
    });
    fs.writeFileSync(journalPath, JSON.stringify(journal));
    fs.writeFileSync(path.join(folder, '9999_made_up_failure.sql'), 'SELECT * FROM no_such_table;');
    const db = createDb(path.join(dir, 'fail.db'));

    expect(() => applyPendingMigrations(db.$client, { migrationsFolder: folder })).toThrow(
      /no_such_table/
    );
    expect(db.$client.prepare('SELECT count(*) AS n FROM __drizzle_migrations').get()).toEqual({
      n: 0,
    });
    const tables = db.$client
      .prepare(
        `SELECT name FROM sqlite_master WHERE type = 'table' AND name <> '__drizzle_migrations'`
      )
      .all();
    expect(tables).toEqual([]);
  });
});
