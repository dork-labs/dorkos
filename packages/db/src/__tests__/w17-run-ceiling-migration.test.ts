/**
 * Migration `w17_run_ceiling` (spec `space-computer-contract` §6.5, step W17):
 * `turn_runs` gains `permission_ceiling`, the bound a run's start held it to,
 * so a rules copy signed again after the home restarts is never looser.
 *
 * A database is built at the shape the migration before it left, by replaying the
 * repo's own history up to the entry before this one, with a run in it; the
 * upgrade keeps the run whole and gives it no ceiling.
 *
 * @module db/tests/w17-run-ceiling-migration
 */
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { describe, expect, it } from 'vitest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DRIZZLE_DIR = path.join(__dirname, '../../drizzle');

/** The migration under test, found in the journal by its tag. */
const TAG = '20261225131339_w17_run_ceiling';
/** The one it follows. */
const PREVIOUS = '20261225104804_dor5325_keys_keep_all_chats';

/** A database at the shape the previous migration left. */
function databaseAtPreviousShape(): Database.Database {
  const folder = mkdtempSync(path.join(tmpdir(), 'dorkos-w17-ceiling-'));
  mkdirSync(path.join(folder, 'meta'));
  const journal = JSON.parse(
    readFileSync(path.join(DRIZZLE_DIR, 'meta/_journal.json'), 'utf-8')
  ) as { entries: { idx: number; tag: string }[] };
  const self = journal.entries.find((entry) => entry.tag === TAG);
  expect(self).toBeDefined();
  const before = journal.entries.filter((entry) => entry.idx < self!.idx);
  expect(before.at(-1)?.tag).toBe(PREVIOUS);
  for (const entry of before) {
    copyFileSync(path.join(DRIZZLE_DIR, `${entry.tag}.sql`), path.join(folder, `${entry.tag}.sql`));
  }
  writeFileSync(
    path.join(folder, 'meta/_journal.json'),
    JSON.stringify({ ...journal, entries: before })
  );
  const sqlite = new Database(':memory:');
  sqlite.pragma('foreign_keys = ON');
  try {
    migrate(drizzle(sqlite), { migrationsFolder: folder });
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
  return sqlite;
}

const columnsOf = (raw: Database.Database) =>
  (raw.prepare('PRAGMA table_info(turn_runs)').all() as { name: string }[]).map((c) => c.name);

describe('migration w17_run_ceiling', () => {
  it('starts from a shape without the column, so the upgrade is what adds it', () => {
    expect(columnsOf(databaseAtPreviousShape())).not.toContain('permission_ceiling');
  });

  it('keeps a run written before it whole, with no ceiling', () => {
    const raw = databaseAtPreviousShape();
    raw
      .prepare(
        `INSERT INTO turn_runs (id, session_id, chat_seq, chain_id, opened_by, status, owner_epoch, marks, rules_version, created_at)
         VALUES ('01HZY8X3K7Q4M2N6P9R5T1V0WR', 'chat-1', 1, '01HZY8X3K7Q4M2N6P9R5T1V0WR', 'caller', 'running',
                 'host:01HZY8X3K7Q4M2N6P9R5T1V0WH:01HZY8X3K7Q4M2N6P9R5T1V0WK', '{"outsider":true}', 3,
                 '2026-12-24T12:00:00.000Z')`
      )
      .run();
    const before = raw.prepare('SELECT * FROM turn_runs').get() as Record<string, unknown>;

    migrate(drizzle(raw), { migrationsFolder: DRIZZLE_DIR });

    expect(columnsOf(raw)).toContain('permission_ceiling');
    const after = raw.prepare('SELECT * FROM turn_runs').get() as Record<string, unknown>;
    expect(after).toEqual({ ...before, permission_ceiling: null });
  });
});
