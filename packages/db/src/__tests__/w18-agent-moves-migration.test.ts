/**
 * Migration `w18_agent_moves` (spec `space-computer-contract` §9, step W18):
 * the table of an agent's moves between computers, and the boot a placed
 * agent's runner lease was last granted to.
 *
 * A database is built at the shape W17's migration left, by replaying the
 * repo's own history up to the entry before this one, with a computer, a
 * placement that holds a lease, and a run in it; the upgrade keeps each whole.
 *
 * @module db/tests/w18-agent-moves-migration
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
const TAG = '20261225043415_w18_agent_moves';
/** The one it follows. */
const PREVIOUS = '20261224210302_w17_run_ceiling';

/** A database at the shape the previous migration left. */
function databaseAtPreviousShape(): Database.Database {
  const folder = mkdtempSync(path.join(tmpdir(), 'dorkos-w18-moves-'));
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

const HOME = '01HZY8X3K7Q4M2N6P9R5T1V0WH';
const OTHER = '01HZY8X3K7Q4M2N6P9R5T1V0WJ';
const AGENT = '01HZY8X3K7Q4M2N6P9R5T1V0WA';
const AT = '2026-12-24T12:00:00.000Z';

/** The upgraded database, with what stood in it before, read back before and after. */
function upgraded() {
  const raw = databaseAtPreviousShape();
  raw
    .prepare(`INSERT INTO space_computers (id, name, kind, linked_at) VALUES (?, 'Home', 'own', ?)`)
    .run(HOME, AT);
  raw
    .prepare(
      `INSERT INTO space_computers (id, channel_computer_id, name, kind, linked_at) VALUES (?, 'cmp-otter', 'Otter', 'added', ?)`
    )
    .run(OTHER, AT);
  raw
    .prepare(
      `INSERT INTO space_computer_agents (agent_id, host_id, home_path, desk_path, facts_version, placed_at, lease_until)
       VALUES (?, ?, '/data/a/home', '/data/a/desk', 4, ?, '2026-12-24T12:05:00.000Z')`
    )
    .run(AGENT, OTHER, AT);
  raw
    .prepare(
      `INSERT INTO turn_runs (id, session_id, chat_seq, chain_id, opened_by, status, owner_epoch, created_at)
       VALUES ('01HZY8X3K7Q4M2N6P9R5T1V0WR', 'chat-1', 1, '01HZY8X3K7Q4M2N6P9R5T1V0WR', 'caller', 'running',
               'host:${OTHER}:01HZY8X3K7Q4M2N6P9R5T1V0WK', ?)`
    )
    .run(AT);
  const read = () => ({
    placement: raw.prepare('SELECT * FROM space_computer_agents').get() as Record<string, unknown>,
    computers: raw.prepare('SELECT * FROM space_computers ORDER BY id').all(),
    run: raw.prepare('SELECT * FROM turn_runs').get(),
  });
  const before = read();
  migrate(drizzle(raw), { migrationsFolder: DRIZZLE_DIR });
  return { raw, before, after: read() };
}

/** Insert a move of {@link AGENT} in `phase`, with the stamps given. */
function move(
  raw: Database.Database,
  id: string,
  phase: string,
  stamps: { placedAt?: string; doneAt?: string; to?: string } = {}
): void {
  raw
    .prepare(
      `INSERT INTO space_computer_agent_moves (id, agent_id, from_host_id, to_host_id, phase, asked_by, asked_at, placed_at, done_at)
       VALUES (?, ?, ?, ?, ?, 'person-1', ?, ?, ?)`
    )
    .run(
      id,
      AGENT,
      OTHER,
      stamps.to ?? HOME,
      phase,
      AT,
      stamps.placedAt ?? null,
      stamps.doneAt ?? null
    );
}

describe('migration w18_agent_moves', () => {
  it('keeps the computers, a placement with its lease and a run whole, and names no boot', () => {
    const { raw, before, after } = upgraded();
    expect(after).toEqual({
      ...before,
      placement: { ...before.placement, lease_boot_id: null },
    });
    expect(raw.prepare('SELECT * FROM space_computer_agent_moves').all()).toEqual([]);
  });

  it('takes one open move per agent, and another once the first is done', () => {
    const { raw } = upgraded();
    move(raw, '01HZY8X3K7Q4M2N6P9R5T1V0M1', 'draining');
    expect(() => move(raw, '01HZY8X3K7Q4M2N6P9R5T1V0M2', 'draining')).toThrow(/UNIQUE/);
    expect(() => move(raw, '01HZY8X3K7Q4M2N6P9R5T1V0M2', 'placed', { placedAt: AT })).toThrow(
      /UNIQUE/
    );
    raw
      .prepare(`UPDATE space_computer_agent_moves SET phase = 'done', placed_at = ?, done_at = ?`)
      .run(AT, AT);
    move(raw, '01HZY8X3K7Q4M2N6P9R5T1V0M2', 'draining');
  });

  it('refuses an unknown phase, a move to the same computer, and stamps that do not fit', () => {
    const { raw } = upgraded();
    const id = '01HZY8X3K7Q4M2N6P9R5T1V0M1';
    expect(() => move(raw, id, 'moving')).toThrow(/CHECK/);
    expect(() => move(raw, id, 'draining', { to: OTHER })).toThrow(/CHECK/);
    expect(() => move(raw, id, 'draining', { placedAt: AT })).toThrow(/CHECK/);
    expect(() => move(raw, id, 'placed')).toThrow(/CHECK/);
    expect(() => move(raw, id, 'done', { placedAt: AT })).toThrow(/CHECK/);
  });
});
