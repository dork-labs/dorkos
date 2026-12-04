/**
 * A network sign-in's stored route becomes `lan` (DOR-5598): the migration
 * changes that one value in that one column, so the device stays signed in, and
 * running it again changes nothing. The devices list reads these same rows;
 * there is no table of its own to move.
 */
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDb, runMigrations } from '../index.js';

const DRIZZLE = fileURLToPath(new URL('../../drizzle/', import.meta.url));
const journal = JSON.parse(readFileSync(join(DRIZZLE, 'meta/_journal.json'), 'utf8')) as {
  entries: { idx: number; tag: string }[];
};
const ours = journal.entries.find((entry) => entry.tag.endsWith('_dor5598_session_route_lan'))!;
const ROUTES = ['local', 'wifi', 'tunnel', 'managed', 'network', 'hub', null, 'WiFi', 'wifi2'];

describe('the session route migration', () => {
  let directory: string;
  let db: ReturnType<typeof createDb>;
  /** Every session column but the route, and the route on its own. */
  const rows = () =>
    db.$client.prepare('SELECT * FROM session ORDER BY id').all() as Record<string, unknown>[];
  const others = () => rows().map(({ route: _route, ...rest }) => rest);

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'session-route-lan-'));
    mkdirSync(join(directory, 'meta'));
    db = createDb(':memory:');
    const before = { ...journal, entries: journal.entries.filter((e) => e.idx < ours.idx) };
    for (const { tag } of before.entries)
      copyFileSync(join(DRIZZLE, `${tag}.sql`), join(directory, `${tag}.sql`));
    writeFileSync(join(directory, 'meta/_journal.json'), JSON.stringify(before));
    migrate(db, { migrationsFolder: directory });
    db.$client.exec(
      `INSERT INTO "user" (id, name, email) VALUES ('owner', 'Owner', 'owner@example.invalid')`
    );
    const add = db.$client.prepare(
      `INSERT INTO session (id, token, expires_at, updated_at, user_id, route, last_active_at,
        wifi_agent_turns_at) VALUES (?, ?, 1800000000000, 1795200000000, 'owner', ?, 1, 2)`
    );
    ROUTES.forEach((route, at) => add.run(`s${at}`, `token-${at}`, route));
  });

  afterEach(() => {
    db.$client.close();
    rmSync(directory, { recursive: true, force: true });
  });

  it('changes only a row that holds the one value, and only its route', () => {
    const untouched = others();
    runMigrations(db);
    expect(rows().map((row) => row.route)).toEqual(
      ROUTES.map((route) => (route === 'wifi' ? 'lan' : route))
    );
    expect(others()).toEqual(untouched);
  });

  it('is one statement on that column, and changes nothing the second time', () => {
    const sql = readFileSync(join(DRIZZLE, `${ours.tag}.sql`), 'utf8');
    const statements = sql
      .replace(/--.*$/gm, '')
      .split(';')
      .filter((part) => part.trim());
    expect(statements.map((part) => part.trim())).toEqual([
      "UPDATE `session` SET `route` = 'lan' WHERE `route` = 'wifi'",
    ]);
    runMigrations(db);
    const once = rows();
    expect(db.$client.prepare(statements[0]!).run().changes).toBe(0);
    expect(rows()).toEqual(once);
  });
});
