/**
 * The program claim lock (DOR-5463): the migration makes `work_program_claims` with no triggers
 * and no foreign key to `apikey` (a key that goes leaves its claims for the server to end with a
 * `released` edge), and the table holds its own rules: one claim per owner and item, a bounded
 * ref, key id and note.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { createDb, runMigrations, type Db } from '../index.js';

let db: Db;
afterEach(() => db.$client.close());

function fresh(): Db {
  db = createDb(':memory:');
  runMigrations(db);
  return db;
}

const insert = (
  target: Db,
  row: { owner?: string; ref?: string; key?: string; note?: string | null }
) =>
  target.$client
    .prepare(
      `INSERT INTO work_program_claims (owner_account_id, item_ref, key_id, note, claimed_at, last_seen_at)
       VALUES (?, ?, ?, ?, '2026-11-29T12:00:00.000Z', '2026-11-29T12:00:00.000Z')`
    )
    .run(row.owner ?? 'owner-1', row.ref ?? 'DOR-1', row.key ?? 'key-1', row.note ?? null);

describe('work_program_claims', () => {
  it('is made with its key index, no triggers and no foreign key', () => {
    const target = fresh();
    const indexes = target.$client
      .prepare(
        `SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'work_program_claims'`
      )
      .all()
      .map((row) => (row as { name: string }).name);
    expect(indexes).toContain('work_program_claims_key_idx');
    expect(
      target.$client
        .prepare(
          `SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'work_program_claims'`
        )
        .all()
    ).toEqual([]);
    expect(target.$client.prepare(`PRAGMA foreign_key_list('work_program_claims')`).all()).toEqual(
      []
    );
  });

  it('holds one claim per owner and item: a second program of the owner can’t land a row', () => {
    const target = fresh();
    insert(target, { key: 'key-1' });
    expect(() => insert(target, { key: 'key-2' })).toThrow(/UNIQUE|PRIMARY KEY/);
    // Another owner's claim space is its own.
    expect(() => insert(target, { owner: 'owner-2', key: 'key-3' })).not.toThrow();
    // A key with no row in `apikey` is kept, for the server to end.
    expect(target.$client.prepare('SELECT count(*) AS n FROM work_program_claims').get()).toEqual({
      n: 2,
    });
  });

  it.each([
    ['an empty ref', { ref: '' }],
    ['a ref past 300 characters', { ref: 'x'.repeat(301) }],
    ['an empty key id', { key: '' }],
    ['a key id past 64 characters', { key: 'k'.repeat(65) }],
    ['a note past 200 characters', { note: 'n'.repeat(201) }],
  ])('refuses %s', (_name, row) => {
    expect(() => insert(fresh(), row)).toThrow(/CHECK/);
  });
});
