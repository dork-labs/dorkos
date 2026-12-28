/**
 * Setup card text is short-lived: saved rows and database copies keep the
 * record, not the text.
 */
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDb, runMigrations } from '../index.js';
import {
  CLEARED_CARD_DETAIL,
  clearKeptSnapshotDetails,
  scrubSnapshot,
  scrubSnapshotOffThread,
  SETUP_CARD_CAPABILITY_IDS,
} from '../snapshot-scrub.js';

const MIGRATIONS = fileURLToPath(new URL('../../drizzle/', import.meta.url));
const JOURNAL = JSON.parse(readFileSync(join(MIGRATIONS, 'meta/_journal.json'), 'utf8')) as {
  entries: { idx: number; tag: string }[];
};
/** Found by name, so a renumber before merge needs no edit here. */
const MIGRATION_IDX = JOURNAL.entries.find((entry) =>
  entry.tag.endsWith('_setup_card_details')
)!.idx;

/** Made up, and long enough to find in a file's raw bytes. */
const DETAIL = 'COLOR: made-up plum marmalade';
const CREATED = '2026-12-01T09:00:00.000Z';
const LATER = '2999-01-01T00:00:00.000Z';
const OTHER = 'marketplace.install';

let dir: string;
let db: ReturnType<typeof createDb>;

function card(id: string, capabilityId: string, over: Record<string, string | null> = {}): void {
  const row = { detail: DETAIL, state: 'pending', consumed_at: null, ...over };
  db.$client
    .prepare(
      `INSERT INTO approvals (id, token_hash, capability_id, capability_title, input_hash, summary,
         detail, state, created_at, expires_at, consumed_at)
       VALUES (?, ?, ?, 'Made-up card', ?, 'A made-up card', ?, ?, ?, ?, ?)`
    )
    .run(
      id,
      `t-${id}`,
      capabilityId,
      `h-${id}`,
      row.detail,
      row.state,
      CREATED,
      LATER,
      row.consumed_at
    );
}

function rows(from: Database.Database): Record<string, { detail: string | null; expires: string }> {
  const all = from
    .prepare('SELECT id, detail, expires_at AS expires FROM approvals ORDER BY id')
    .all() as { id: string; detail: string | null; expires: string }[];
  return Object.fromEntries(all.map(({ id, ...rest }) => [id, rest]));
}

const holdsDetail = (file: string) => readFileSync(file).includes(Buffer.from(DETAIL));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'setup-card-details-'));
});

afterEach(() => {
  if (db.$client.open) db.$client.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('the upgrade', () => {
  function migrateThrough(lastIdx: number): void {
    const folder = join(dir, 'drizzle');
    mkdirSync(join(folder, 'meta'), { recursive: true });
    const journal = { ...JOURNAL, entries: JOURNAL.entries.filter((e) => e.idx <= lastIdx) };
    for (const { tag } of journal.entries) {
      copyFileSync(join(MIGRATIONS, `${tag}.sql`), join(folder, `${tag}.sql`));
    }
    writeFileSync(join(folder, 'meta/_journal.json'), JSON.stringify(journal));
    migrate(db, { migrationsFolder: folder });
  }

  it('shortens each saved setup card, ends the waiting ones, and leaves every other row', () => {
    db = createDb(join(dir, 'dork.db'));
    migrateThrough(MIGRATION_IDX - 1);
    SETUP_CARD_CAPABILITY_IDS.forEach((id, index) => card(`waiting-${index}`, id));
    const [setup] = SETUP_CARD_CAPABILITY_IDS;
    card('granted', setup, { state: 'granted' });
    card('spent', setup, { consumed_at: '2026-12-01T10:00:00.000Z' });
    card('plain', setup, { detail: null });
    card('other', OTHER);

    migrateThrough(MIGRATION_IDX);

    const after = rows(db.$client);
    SETUP_CARD_CAPABILITY_IDS.forEach((_id, index) => {
      const row = after[`waiting-${index}`]!;
      expect(row.detail).toBe(CLEARED_CARD_DETAIL);
      expect(row.expires).toBe(CREATED);
    });
    expect(after.granted).toEqual({ detail: CLEARED_CARD_DETAIL, expires: LATER });
    expect(after.spent).toEqual({ detail: CLEARED_CARD_DETAIL, expires: LATER });
    expect(after.plain!.detail).toBeNull();
    expect(after.other).toEqual({ detail: DETAIL, expires: LATER });
  });
});

describe('backup copies', () => {
  const [setup] = SETUP_CARD_CAPABILITY_IDS;

  beforeEach(() => {
    db = createDb(join(dir, 'dork.db'));
    runMigrations(db);
  });

  /** A copy of the test database as it stands. */
  function copyTo(name: string): string {
    const file = join(dir, name);
    db.$client.prepare('VACUUM INTO ?').run(file);
    return file;
  }

  function readRows(file: string) {
    const copy = new Database(file, { readonly: true });
    try {
      return rows(copy);
    } finally {
      copy.close();
    }
  }

  it.each([
    ['on the thread', async (file: string) => scrubSnapshot(file)],
    ['in a worker', scrubSnapshotOffThread],
  ])('a new copy keeps the row and the short line, %s', async (_where, scrub) => {
    card('setup', setup);
    const file = copyTo('copy.db');
    expect(holdsDetail(file)).toBe(true);
    await scrub(file);
    expect(readRows(file).setup!.detail).toBe(CLEARED_CARD_DETAIL);
    expect(holdsDetail(file)).toBe(false);
    expect(rows(db.$client).setup!.detail).toBe(DETAIL);
  });

  it('tidies the copies already kept, once, and touches no other file', async () => {
    card('setup', setup);
    mkdirSync(join(dir, 'backups'));
    const kept = ['dork-auto-20261201-daily.db', 'dork-20261130-daily.db'].map((name) =>
      copyTo(`backups/${name}`)
    );
    const foreign = copyTo('backups/personal.db');
    const old = new Database(join(dir, 'backups/dork-20250101-daily.db'));
    old.exec("CREATE TABLE notes (text TEXT); INSERT INTO notes VALUES ('kept')");
    old.close();
    writeFileSync(join(dir, 'backups/dork-20250102-daily.db'), 'not a database');
    const names = readdirSync(join(dir, 'backups')).sort();
    const log = { info: vi.fn(), warn: vi.fn() };

    await clearKeptSnapshotDetails(join(dir, 'backups'), log);

    for (const file of kept) {
      expect(readRows(file).setup).toEqual({ detail: CLEARED_CARD_DETAIL, expires: CREATED });
      expect(holdsDetail(file)).toBe(false);
    }
    expect(holdsDetail(foreign)).toBe(true);
    expect(readdirSync(join(dir, 'backups')).sort()).toEqual(names);
    expect(log.warn).toHaveBeenCalledTimes(1);

    const once = kept.map((file) => readFileSync(file));
    await clearKeptSnapshotDetails(join(dir, 'backups'), log);
    kept.forEach((file, index) => expect(readFileSync(file).equals(once[index]!)).toBe(true));
  });

  it('leaves a copy still being written for next time, and opens one with a journal', async () => {
    card('setup', setup);
    mkdirSync(join(dir, 'backups'));
    const writing = copyTo('backups/dork-auto-20261202-daily.db');
    writeFileSync(`${writing}.partial`, '');
    const stopped = copyTo('backups/dork-auto-20261203-daily.db');
    writeFileSync(`${stopped}-journal`, '');
    const log = { info: vi.fn(), warn: vi.fn() };

    await clearKeptSnapshotDetails(join(dir, 'backups'), log);
    expect(readRows(writing).setup!.detail).toBe(DETAIL);
    expect(readRows(stopped).setup!.detail).toBe(CLEARED_CARD_DETAIL);

    rmSync(`${writing}.partial`);
    await clearKeptSnapshotDetails(join(dir, 'backups'), log);
    expect(readRows(writing).setup!.detail).toBe(CLEARED_CARD_DETAIL);
    expect(log.warn).not.toHaveBeenCalled();
  });

  it('is quiet with no backup folder', async () => {
    const log = { info: vi.fn(), warn: vi.fn() };
    await clearKeptSnapshotDetails(join(dir, 'missing'), log);
    expect(log.warn).not.toHaveBeenCalled();
  });
});
