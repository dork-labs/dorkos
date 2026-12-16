/**
 * DOR-5703 asks whoever gave a to-do what next once its run ends with it still open, claimed on
 * the started row's `reason`. The upgrade marks every run from before it handled, so the first
 * pass asks about none of them; a waiting row and a run already handled stay as they were.
 */
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDb } from '../index.js';

const MIGRATIONS = fileURLToPath(new URL('../../drizzle/', import.meta.url));
const JOURNAL = JSON.parse(readFileSync(join(MIGRATIONS, 'meta/_journal.json'), 'utf8')) as {
  entries: { idx: number; tag: string }[];
};
/** Found by name, so a renumber before merge needs no edit here. */
const MIGRATION_IDX = JOURNAL.entries.find((entry) =>
  entry.tag.endsWith('_dor5703_mark_old_runs_handled')
)!.idx;

describe('runs from before DOR-5703 are marked handled', () => {
  let directory: string;
  let db: ReturnType<typeof createDb>;

  function migrateThrough(lastIdx: number): void {
    const journal = { ...JOURNAL, entries: JOURNAL.entries.filter((e) => e.idx <= lastIdx) };
    for (const entry of journal.entries) {
      copyFileSync(join(MIGRATIONS, `${entry.tag}.sql`), join(directory, `${entry.tag}.sql`));
    }
    writeFileSync(join(directory, 'meta/_journal.json'), JSON.stringify(journal));
    migrate(db, { migrationsFolder: directory });
  }

  function turn(id: string, status: string, reason: string | null) {
    db.$client
      .prepare(
        `INSERT INTO todo_turns (id, todo_id, agent_id, charged_to, status, reason, day,
           session_id, created_at, started_at)
         VALUES (?, ?, 'agent-pip', NULL, ?, ?, '2026-12-01', NULL, ?, NULL)`
      )
      .run(id, `todo-${id}`, status, reason, '2026-12-01T09:00:00.000Z');
  }

  function reasonOf(id: string): unknown {
    return (
      db.$client.prepare('SELECT reason FROM todo_turns WHERE id = ?').get(id) as {
        reason: unknown;
      }
    ).reason;
  }

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'mark-old-runs-handled-migration-'));
    mkdirSync(join(directory, 'meta'));
    db = createDb(':memory:');
    migrateThrough(MIGRATION_IDX - 1);
  });

  afterEach(() => {
    if (db.$client.open) db.$client.close();
    rmSync(directory, { recursive: true, force: true });
  });

  it('marks each started run handled and leaves every other row alone', () => {
    turn('old-run', 'started', null);
    turn('asked-run', 'started', 'run ended: asked');
    turn('waiting', 'retry', 'waiting for a free slot');
    turn('held', 'held', 'paused');
    migrateThrough(MIGRATION_IDX);
    expect(reasonOf('old-run')).toBe('run ended');
    expect(reasonOf('asked-run')).toBe('run ended: asked');
    expect(reasonOf('waiting')).toBe('waiting for a free slot');
    expect(reasonOf('held')).toBe('paused');
  });
});
