/**
 * T11b step 2 (DOR-5500), proof F78: the migration rebuilds `turn_runs` to let a run wait on
 * `source_deferred` or `account_out`, keeping every row and index, and drops `turn_start_seq`
 * from the acceptance receipts, keeping their other columns.
 */
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDb } from '../index.js';

const MIGRATIONS = fileURLToPath(new URL('../../drizzle/', import.meta.url));

/** The journal index of the migration under test, found by its tag so a renumber cannot hide it. */
const MIGRATION_IDX = (
  JSON.parse(readFileSync(join(MIGRATIONS, 'meta/_journal.json'), 'utf8')) as {
    entries: { idx: number; tag: string }[];
  }
).entries.find((entry) => entry.tag.endsWith('_dor5500_page_starts'))!.idx;

describe('the page starts migration (DOR-5500, F78)', () => {
  let directory: string;
  let db: ReturnType<typeof createDb>;

  /** Migrate up to and including one journal index, no further. */
  function migrateThrough(lastIdx: number) {
    const journal = JSON.parse(readFileSync(join(MIGRATIONS, 'meta/_journal.json'), 'utf8'));
    journal.entries = journal.entries.filter((entry: { idx: number }) => entry.idx <= lastIdx);
    for (const entry of journal.entries)
      copyFileSync(join(MIGRATIONS, `${entry.tag}.sql`), join(directory, `${entry.tag}.sql`));
    writeFileSync(join(directory, 'meta/_journal.json'), JSON.stringify(journal));
    migrate(db, { migrationsFolder: directory });
  }

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'page-starts-migration-'));
    mkdirSync(join(directory, 'meta'));
    db = createDb(':memory:');
  });

  afterEach(() => {
    db.$client.close();
    rmSync(directory, { recursive: true, force: true });
  });

  const run = (id: string, seq: number, status: string, waitReason: string | null) =>
    db.$client
      .prepare(
        `INSERT INTO turn_runs (id, session_id, chat_seq, chain_id, opened_by, status, wait_reason, created_at)
         VALUES (?, 'chat-1', ?, ?, 'caller', ?, ?, '2026-11-30T12:00:00.000Z')`
      )
      .run(id, seq, `chain-${id}`, status, waitReason);

  const indexesOf = (table: string) =>
    (
      db.$client
        .prepare(`SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = ?`)
        .all(table) as { name: string; sql: string | null }[]
    ).sort((a, b) => a.name.localeCompare(b.name));

  const columnsOf = (table: string) =>
    (db.$client.prepare(`PRAGMA table_info('${table}')`).all() as { name: string }[]).map(
      (column) => column.name
    );

  /** One receipt row, every column filled, `turn_start_seq` among them. */
  function receipt() {
    const columns = db.$client
      .prepare(`PRAGMA table_info('session_message_acceptance_receipts')`)
      .all() as { name: string; type: string }[];
    const values = columns.map((column) =>
      column.name === 'state'
        ? 'turn_started'
        : column.type.toLowerCase() === 'integer'
          ? 7
          : `v-${column.name}`
    );
    db.$client
      .prepare(
        `INSERT INTO session_message_acceptance_receipts (${columns.map((c) => c.name).join(', ')})
         VALUES (${columns.map(() => '?').join(', ')})`
      )
      .run(...values);
    return Object.fromEntries(columns.map((column, i) => [column.name, values[i]]));
  }

  it('keeps every run and index, and lets a run wait at its source or for an account', () => {
    migrateThrough(MIGRATION_IDX - 1);
    run('run-queued', 1, 'queued', 'chat_busy');
    run('run-ended', 2, 'ended', null);
    expect(() => run('run-early', 3, 'queued', 'source_deferred')).toThrow(/CHECK/);
    const indexesBefore = indexesOf('turn_runs');
    const runsBefore = db.$client.prepare('SELECT * FROM turn_runs ORDER BY id').all();

    migrateThrough(MIGRATION_IDX);

    expect(db.$client.prepare('SELECT * FROM turn_runs ORDER BY id').all()).toEqual(runsBefore);
    expect(indexesOf('turn_runs')).toEqual(indexesBefore);
    expect(() => run('run-deferred', 3, 'queued', 'source_deferred')).not.toThrow();
    expect(() => run('run-out', 4, 'queued', 'account_out')).not.toThrow();
    expect(() => run('run-unknown', 5, 'queued', 'gone_fishing')).toThrow(/CHECK/);
  });

  it('drops turn_start_seq from the receipts and keeps every other column', () => {
    migrateThrough(MIGRATION_IDX - 1);
    expect(columnsOf('session_message_acceptance_receipts')).toContain('turn_start_seq');
    const before = receipt();

    migrateThrough(MIGRATION_IDX);

    const { turn_start_seq: _dropped, ...kept } = before;
    expect(columnsOf('session_message_acceptance_receipts')).toEqual(Object.keys(kept));
    expect(db.$client.prepare('SELECT * FROM session_message_acceptance_receipts').get()).toEqual(
      kept
    );
  });
});
