import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createDb, migrationsFolder, runMigrations } from '@dorkos/db';
import { assertDataKept, plantData } from '../kept-data';

const AT = '2026-01-01T00:00:00.000Z';
const created: string[] = [];

/** Run SQL on a home's database. */
function sql(home: string, statement: string): void {
  const db = new DatabaseSync(path.join(home, '.dork', 'dork.db'));
  db.exec(statement);
  db.close();
}

/** Bring a home's database up to the newest change, or to the one before it. */
function migrate(home: string, options: { stopBeforeNewest: boolean }): void {
  const folder = mkdtempSync(path.join(tmpdir(), 'kept-data-migrations-'));
  created.push(folder);
  cpSync(migrationsFolder(), folder, { recursive: true });
  if (options.stopBeforeNewest) {
    const file = path.join(folder, 'meta', '_journal.json');
    const journal = JSON.parse(readFileSync(file, 'utf8'));
    writeFileSync(file, JSON.stringify({ ...journal, entries: journal.entries.slice(0, -1) }));
  }
  const db = createDb(path.join(home, '.dork', 'dork.db'));
  runMigrations(db, folder);
  db.$client.close();
}

/** A home an older release started on: one database change behind, with its own first rows. */
function oldHome({ rows = true } = {}): string {
  const home = mkdtempSync(path.join(tmpdir(), 'kept-data-'));
  created.push(home);
  mkdirSync(path.join(home, '.dork'));
  writeFileSync(
    path.join(home, '.dork', 'config.json'),
    // The app saves nested answers too, so they must compare by content.
    JSON.stringify({ telemetry: { usage: false, destinations: { made: 'up' } } })
  );
  migrate(home, { stopBeforeNewest: true });
  if (!rows) return home;
  sql(
    home,
    `INSERT INTO authors (id, kind, natural_key, display_name, created_at)
       VALUES ('author-1', 'system', 'system', 'DorkOS', '${AT}');
     INSERT INTO rooms (id, kind, slug, title, created_at, last_activity_at)
       VALUES ('room-1', 'channel', 'team', 'Team', '${AT}', '${AT}');
     INSERT INTO agents (id, name, runtime, project_path, registered_at, updated_at)
       VALUES ('agent-1', 'dorkbot', 'claude-code', '/made/up', '${AT}', '${AT}');`
  );
  return home;
}

afterEach(() => {
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('the update proof’s data check', () => {
  it('passes when the new app updated the database and kept everything', () => {
    const home = oldHome();
    const before = plantData(home);
    migrate(home, { stopBeforeNewest: false });
    expect(assertDataKept(home, before)).toContain('all still there');
  });

  it.each([
    ['a message that changed', `UPDATE room_entries SET body = '{}'`, 'room_entries.body'],
    ['a lost made-up channel', `DELETE FROM rooms WHERE slug = 'lemonade-stand'`, 'row is gone'],
    ['a lost row of the old app’s own', `DELETE FROM agents`, 'agents: row agent-1 is gone'],
  ])('catches %s', (_what, damage, problem) => {
    const home = oldHome();
    const before = plantData(home);
    migrate(home, { stopBeforeNewest: false });
    sql(home, damage);
    expect(() => assertDataKept(home, before)).toThrow(problem);
  });

  it('catches settings that were reset', () => {
    const home = oldHome();
    const before = plantData(home);
    migrate(home, { stopBeforeNewest: false });
    writeFileSync(path.join(home, '.dork', 'config.json'), '{}');
    expect(() => assertDataKept(home, before)).toThrow('telemetry.usage');
  });

  // The data is all there, but only because nothing opened it.
  it('catches a new app that never opened the data', () => {
    const home = oldHome();
    expect(() => assertDataKept(home, plantData(home))).toThrow('never applied');
  });

  it('refuses an old app that wrote nothing', () => {
    expect(() => plantData(oldHome({ rows: false }))).toThrow('nothing to keep');
  });
});
