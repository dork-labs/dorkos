/**
 * The two remote-turns migrations upgrade a database that already holds rows
 * (spec `space-computer-contract` W15, W16):
 *
 * - `w15_remote_turns` adds `turn_runs.rules_version`, then rebuilds
 *   `turn_runs` to widen its CHECKs: a run written before it survives the
 *   rebuild intact, with `rules_version` 0.
 * - `w16_pending_answers` adds `wire_pending_answers`: a run and a queued
 *   remote message written before it survive, and the new table takes a row.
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

/** A migration's journal index, found by its tag so a renumber cannot hide it. */
const idxOf = (suffix: string) => JOURNAL.entries.find((entry) => entry.tag.endsWith(suffix))!.idx;

const RUN = '01KJXYKJYW4N8QGQ5W4GB6YR01';
const CHAT = '0b4b1a2c-3d4e-4f50-8a6b-7c8d9e0f1a2b';

describe('the remote-turns migrations, on a database with rows', () => {
  let directory: string;
  let db: ReturnType<typeof createDb>;

  /** Migrate up to and including one journal index, no further. */
  function migrateThrough(lastIdx: number) {
    const journal = { ...JOURNAL, entries: JOURNAL.entries.filter((e) => e.idx <= lastIdx) };
    for (const entry of journal.entries)
      copyFileSync(join(MIGRATIONS, `${entry.tag}.sql`), join(directory, `${entry.tag}.sql`));
    writeFileSync(join(directory, 'meta/_journal.json'), JSON.stringify(journal));
    migrate(db, { migrationsFolder: directory });
  }

  /** A run as an older build wrote it, with only its required columns and a few others. */
  function oldRun() {
    db.$client
      .prepare(
        `INSERT INTO turn_runs (id, session_id, chat_seq, chain_id, opened_by, status, wait_reason, agent_id, created_at)
         VALUES (?, ?, 1, ?, 'caller', 'queued', 'chat_busy', 'agent-1', '2026-12-01T00:00:00.000Z')`
      )
      .run(RUN, CHAT, RUN);
  }

  const runRow = () =>
    db.$client.prepare('SELECT * FROM turn_runs WHERE id = ?').get(RUN) as
      Record<string, unknown> | undefined;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'remote-turns-migrations-'));
    mkdirSync(join(directory, 'meta'));
    db = createDb(':memory:');
  });

  afterEach(() => {
    db.$client.close();
    rmSync(directory, { recursive: true, force: true });
  });

  it('w15_remote_turns keeps a run through the turn_runs rebuild, with rules_version 0', () => {
    const w15 = idxOf('_w15_remote_turns');
    migrateThrough(w15 - 1);
    oldRun();
    const before = runRow()!;
    migrateThrough(w15);
    expect(runRow()).toEqual({ ...before, rules_version: 0 });
  });

  it('w16_pending_answers keeps every row before it, and its table takes an answer', () => {
    const w16 = idxOf('_w16_pending_answers');
    migrateThrough(w16 - 1);
    oldRun();
    db.$client
      .prepare(
        `INSERT INTO remote_chat_queue (id, session_id, position, content, created_at)
         VALUES ('m1', ?, 0, 'And the docs.', 1)`
      )
      .run(CHAT);
    const before = runRow()!;
    migrateThrough(w16);
    expect(runRow()).toEqual(before);
    expect(db.$client.prepare('SELECT id, state FROM remote_chat_queue').all()).toEqual([
      { id: 'm1', state: 'queued' },
    ]);
    db.$client
      .prepare(
        `INSERT INTO wire_pending_answers (host_id, boot_id, run_id, ask_id, input_digest, response, given_at)
         VALUES ('h', 'b', ?, 'toolu_1', 'd', '{"kind":"tool","approved":true}', 1)`
      )
      .run(RUN);
    expect(db.$client.prepare('SELECT run_id FROM wire_pending_answers').all()).toEqual([
      { run_id: RUN },
    ]);
  });
});
