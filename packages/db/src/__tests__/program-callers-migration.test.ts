/**
 * A program's row beside its key (DOR-5313, spec `send-to-an-agent` §8.1 and
 * §8.5): the upgrade gives every key that exists a row at the lowest level,
 * untrusted, with all-chats reach only because it is carried over; the seeded
 * legacy MCP key is marked a peer and gets no row; and the table holds its
 * rules itself.
 */
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { afterEach, describe, expect, it } from 'vitest';
import { createDb, runMigrations, type Db } from '../index.js';

const MIGRATIONS = fileURLToPath(new URL('../../drizzle/', import.meta.url));

/** The journal index of the migration that makes `program_callers`. */
const PROGRAMS_IDX = 225;

const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

/** Run the migrations up to and including one journal index on `db`. */
function migrateThrough(db: Db, lastIdx: number): void {
  const directory = mkdtempSync(join(tmpdir(), 'program-callers-'));
  directories.push(directory);
  mkdirSync(join(directory, 'meta'));
  const journal = JSON.parse(readFileSync(join(MIGRATIONS, 'meta/_journal.json'), 'utf8'));
  journal.entries = journal.entries.filter((entry: { idx: number }) => entry.idx <= lastIdx);
  for (const entry of journal.entries as { tag: string }[]) {
    copyFileSync(join(MIGRATIONS, `${entry.tag}.sql`), join(directory, `${entry.tag}.sql`));
  }
  writeFileSync(join(directory, 'meta/_journal.json'), JSON.stringify(journal));
  migrate(db, { migrationsFolder: directory });
}

/** Insert one key as Better Auth would store it. */
function insertKey(
  db: Db,
  key: { id: string; name: string | null; start: string | null; prefix?: string | null }
): void {
  db.$client
    .prepare(
      `INSERT INTO apikey (id, name, start, prefix, reference_id, key, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'owner-1', ?, 1, 1)`
    )
    .run(key.id, key.name, key.start, key.prefix ?? null, `hash-${key.id}`);
}

describe('program_callers through the upgrade', () => {
  it('gives every existing key a carried-over row and marks the legacy MCP key a peer', () => {
    const db = createDb(':memory:');
    migrateThrough(db, PROGRAMS_IDX - 1);
    // P25's install: three keys from before the upgrade, one named and two not,
    // and the key the old `config.mcp.apiKey` was seeded as.
    insertKey(db, { id: 'key-named', name: 'Nightly report', start: 'dk_ab', prefix: 'dk_' });
    insertKey(db, { id: 'key-bare-1', name: null, start: 'dk_cd', prefix: 'dk_' });
    insertKey(db, { id: 'key-bare-2', name: null, start: 'dk_ef', prefix: 'dk_' });
    insertKey(db, { id: 'key-legacy', name: 'Legacy MCP key', start: null });
    migrateThrough(db, PROGRAMS_IDX);

    const rows = db.$client
      .prepare(
        'SELECT key_id, level_json, words_trusted, reach, carried_over, set_by FROM program_callers ORDER BY key_id'
      )
      .all();
    expect(rows).toEqual(
      ['key-bare-1', 'key-bare-2', 'key-named'].map((keyId) => ({
        key_id: keyId,
        level_json: null,
        words_trusted: 0,
        reach: 'all',
        carried_over: 1,
        set_by: null,
      }))
    );
    expect(db.$client.prepare('SELECT key_id, mark FROM credential_marks').all()).toEqual([
      { key_id: 'key-legacy', mark: 'legacy-mcp' },
    ]);
  });

  it('marks nothing a peer for a key that only shares the legacy name', () => {
    const db = createDb(':memory:');
    migrateThrough(db, PROGRAMS_IDX - 1);
    insertKey(db, { id: 'key-lookalike', name: 'Legacy MCP key', start: 'dk_zz', prefix: 'dk_' });
    migrateThrough(db, PROGRAMS_IDX);
    expect(db.$client.prepare('SELECT COUNT(*) AS n FROM credential_marks').get()).toEqual({
      n: 0,
    });
    expect(db.$client.prepare('SELECT reach FROM program_callers').all()).toEqual([
      { reach: 'all' },
    ]);
  });
});

describe('program_callers holds its own rules', () => {
  function fresh(): Db {
    const db = createDb(':memory:');
    runMigrations(db);
    insertKey(db, { id: 'key-new', name: 'Deploy bot', start: 'dk_gh', prefix: 'dk_' });
    return db;
  }

  it('starts a new row untrusted, with its own conversations, not carried over', () => {
    const db = fresh();
    db.$client
      .prepare("INSERT INTO program_callers (key_id, updated_at) VALUES ('key-new', 'now')")
      .run();
    expect(
      db.$client
        .prepare('SELECT level_json, words_trusted, reach, carried_over FROM program_callers')
        .get()
    ).toEqual({ level_json: null, words_trusted: 0, reach: 'own', carried_over: 0 });
  });

  it.each([
    ["reach = 'some'", "'some', 0, NULL"],
    ['a carried-over row with its own conversations', "'own', 1, NULL"],
    ['a level that is not JSON', "'own', 0, 'edit'"],
  ])('refuses %s', (_name, values) => {
    const db = fresh();
    expect(() =>
      db.$client
        .prepare(
          `INSERT INTO program_callers (key_id, reach, carried_over, level_json, updated_at)
           VALUES ('key-new', ${values}, 'now')`
        )
        .run()
    ).toThrow(/CHECK constraint failed/);
  });

  it('refuses a row for no key', () => {
    const db = fresh();
    expect(() =>
      db.$client
        .prepare("INSERT INTO program_callers (key_id, updated_at) VALUES ('key-gone', 'now')")
        .run()
    ).toThrow(/FOREIGN KEY constraint failed/);
  });

  it('removes a key’s row with the key', () => {
    const db = fresh();
    db.$client
      .prepare("INSERT INTO program_callers (key_id, updated_at) VALUES ('key-new', 'now')")
      .run();
    db.$client.prepare("DELETE FROM apikey WHERE id = 'key-new'").run();
    expect(db.$client.prepare('SELECT COUNT(*) AS n FROM program_callers').get()).toEqual({ n: 0 });
  });
});

describe('the shared MCP key from before sign-in goes (DOR-5614)', () => {
  /** The journal index of the migration that removes it. */
  const DROP_IDX = 255;

  it('deletes the marked key and its mark table, and keeps every other key', () => {
    const db = createDb(':memory:');
    migrateThrough(db, DROP_IDX - 1);
    insertKey(db, { id: 'key-legacy', name: 'Legacy MCP key', start: null });
    insertKey(db, { id: 'key-named', name: 'Nightly report', start: 'dk_ab', prefix: 'dk_' });
    db.$client
      .prepare("INSERT INTO credential_marks (key_id, mark) VALUES ('key-legacy', 'legacy-mcp')")
      .run();
    db.$client
      .prepare("INSERT INTO program_callers (key_id, updated_at) VALUES ('key-named', 'now')")
      .run();
    migrateThrough(db, DROP_IDX);

    expect(db.$client.prepare('SELECT id FROM apikey').all()).toEqual([{ id: 'key-named' }]);
    expect(db.$client.prepare('SELECT key_id FROM program_callers').all()).toEqual([
      { key_id: 'key-named' },
    ]);
    expect(
      db.$client
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'credential_marks'"
        )
        .all()
    ).toEqual([]);
  });
});

describe('keys with no reach set keep all chats (DOR-5325)', () => {
  /** The migration's tag ends so; the lead numbers it when the change opens. */
  const TAG_SUFFIX = '_dor5325_keys_keep_all_chats';

  /** The journal index of that migration. */
  function reachIdx(): number {
    const journal = JSON.parse(readFileSync(join(MIGRATIONS, 'meta/_journal.json'), 'utf8'));
    const entry = (journal.entries as { idx: number; tag: string }[]).find((each) =>
      each.tag.endsWith(TAG_SUFFIX)
    );
    if (!entry) throw new Error(`No migration whose tag ends ${TAG_SUFFIX}`);
    return entry.idx;
  }

  it('gives a carried-over `all` row only to a key with none, and leaves every row as it was', () => {
    const idx = reachIdx();
    const db = createDb(':memory:');
    migrateThrough(db, idx - 1);
    insertKey(db, { id: 'key-no-row', name: 'Made between', start: 'dk_aa', prefix: 'dk_' });
    insertKey(db, { id: 'key-own', name: 'Narrow', start: 'dk_bb', prefix: 'dk_' });
    insertKey(db, { id: 'key-all', name: 'Wide', start: 'dk_cc', prefix: 'dk_' });
    const write = db.$client.prepare(
      `INSERT INTO program_callers (key_id, level_json, words_trusted, reach, carried_over, set_by, updated_at)
       VALUES (?, ?, ?, ?, 0, 'owner-1', 'then')`
    );
    write.run('key-own', '{"asks":"always","reach":"edit"}', 1, 'own');
    write.run('key-all', null, 0, 'all');
    migrateThrough(db, idx);

    expect(
      db.$client
        .prepare(
          'SELECT key_id, level_json, words_trusted, reach, carried_over, set_by, updated_at = ? AS kept FROM program_callers ORDER BY key_id'
        )
        .all('then')
    ).toEqual([
      {
        key_id: 'key-all',
        level_json: null,
        words_trusted: 0,
        reach: 'all',
        carried_over: 0,
        set_by: 'owner-1',
        kept: 1,
      },
      {
        key_id: 'key-no-row',
        level_json: null,
        words_trusted: 0,
        reach: 'all',
        carried_over: 1,
        set_by: null,
        kept: 0,
      },
      {
        key_id: 'key-own',
        level_json: '{"asks":"always","reach":"edit"}',
        words_trusted: 1,
        reach: 'own',
        carried_over: 0,
        set_by: 'owner-1',
        kept: 1,
      },
    ]);
  });

  it('runs after the legacy MCP key is deleted, so that key never gets a row', () => {
    const journal = JSON.parse(readFileSync(join(MIGRATIONS, 'meta/_journal.json'), 'utf8'));
    const tags = (journal.entries as { idx: number; tag: string }[]).map((each) => each.tag);
    const dropIdx = tags.findIndex((tag) => tag.endsWith('_dor5614_drop_legacy_mcp_key'));
    const seatsIdx = tags.findIndex((tag) => tag.endsWith('_dor5318_agent_send_seats'));
    const reach = reachIdx();
    expect(dropIdx).toBeGreaterThanOrEqual(0);
    expect(seatsIdx).toBeGreaterThan(dropIdx);
    expect(reach).toBeGreaterThan(seatsIdx);

    const db = createDb(':memory:');
    migrateThrough(db, dropIdx - 1);
    insertKey(db, { id: 'key-legacy', name: 'Legacy MCP key', start: null });
    insertKey(db, { id: 'key-named', name: 'Nightly report', start: 'dk_ab', prefix: 'dk_' });
    db.$client
      .prepare("INSERT INTO credential_marks (key_id, mark) VALUES ('key-legacy', 'legacy-mcp')")
      .run();
    migrateThrough(db, reach);

    expect(db.$client.prepare('SELECT id FROM apikey').all()).toEqual([{ id: 'key-named' }]);
    expect(db.$client.prepare('SELECT key_id, reach FROM program_callers').all()).toEqual([
      { key_id: 'key-named', reach: 'all' },
    ]);
  });
});
