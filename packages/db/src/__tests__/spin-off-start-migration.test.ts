/**
 * The `spin_off_start` migration (spec `fewer-asks` item 12): every agent-launched chat that exists
 * before the column is recorded as `legacy`, so it reads as it always has; any other chat keeps no
 * value, and a chat launched after it starts with none until its launch writes one.
 */
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDb } from '../index.js';

/** The journal index of the migration under test, found by its tag so a renumber cannot hide it. */
const MIGRATION_IDX = (
  JSON.parse(
    readFileSync(
      fileURLToPath(new URL('../../drizzle/meta/_journal.json', import.meta.url)),
      'utf8'
    )
  ) as { entries: { idx: number; tag: string }[] }
).entries.find((entry) => entry.tag.endsWith('_spin_off_start'))!.idx;

describe('the spin-off start migration', () => {
  let directory: string;
  let db: ReturnType<typeof createDb>;

  /** Migrate up to and including one journal index, no further. */
  function migrateThrough(lastIdx: number) {
    const migrations = fileURLToPath(new URL('../../drizzle/', import.meta.url));
    const journal = JSON.parse(readFileSync(join(migrations, 'meta/_journal.json'), 'utf8'));
    journal.entries = journal.entries.filter((entry: { idx: number }) => entry.idx <= lastIdx);
    for (const entry of journal.entries)
      copyFileSync(join(migrations, `${entry.tag}.sql`), join(directory, `${entry.tag}.sql`));
    writeFileSync(join(directory, 'meta/_journal.json'), JSON.stringify(journal));
    migrate(db, { migrationsFolder: directory });
  }

  /** A chat's row, as a launch leaves it. */
  function chat(id: string, launchOrigin: string | null) {
    db.$client
      .prepare(
        `INSERT INTO session_metadata (session_id, runtime, launch_origin, created_at)
         VALUES (?, 'claude-code', ?, '2026-11-01T00:00:00.000Z')`
      )
      .run(id, launchOrigin);
  }

  function startOf(id: string): string | null {
    return (
      db.$client
        .prepare('SELECT spin_off_start AS start FROM session_metadata WHERE session_id = ?')
        .get(id) as { start: string | null }
    ).start;
  }

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'spin-off-start-'));
    mkdirSync(join(directory, 'meta'));
    db = createDb(':memory:');
  });

  afterEach(() => {
    db.$client.close();
    rmSync(directory, { recursive: true, force: true });
  });

  it('records every agent-launched chat that existed before it as legacy, and no other', () => {
    migrateThrough(MIGRATION_IDX - 1);
    chat('old-spin-off', 'agent-launch');
    chat('person-chat', 'interactive');
    chat('unknown-origin', null);
    migrateThrough(MIGRATION_IDX);
    expect(startOf('old-spin-off')).toBe('legacy');
    expect(startOf('person-chat')).toBeNull();
    expect(startOf('unknown-origin')).toBeNull();
  });

  it('leaves an agent-launched chat started after it with no value', () => {
    migrateThrough(MIGRATION_IDX);
    chat('new-spin-off', 'agent-launch');
    expect(startOf('new-spin-off')).toBeNull();
  });
});
