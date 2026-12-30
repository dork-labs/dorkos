/**
 * Team writes are off after an upgrade: a database from the version before them, with a connected
 * Linear account whose writes-back switch is on, comes up with team writes off, even once the
 * account passes DorkOS's check. Only the owner turns it on.
 *
 * @vitest-environment node
 */
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { connections, createDb, runMigrations, type Db } from '@dorkos/db';
import {
  connectionWriteSwitches,
  setTeamWritesReady,
  teamWritesConfirmedFor,
} from '../../team-writes-store.js';

const OWNER = { kind: 'local_install', installationId: 'install-a' } as const;
const NOW = '2026-12-01T12:00:00.000Z';
const HISTORY = fileURLToPath(
  new URL('../../../../../../../../packages/db/drizzle/', import.meta.url)
);

let directory: string;
let db: Db;

/** Bring the database to the shape it had just before the migration with this name. */
function migrateToJustBefore(name: string): void {
  const older = path.join(directory, 'migrations');
  cpSync(HISTORY, older, { recursive: true });
  const journalPath = path.join(older, 'meta', '_journal.json');
  const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as { entries: { tag: string }[] };
  const at = journal.entries.findIndex((entry) => entry.tag.endsWith(name));
  expect(at).toBeGreaterThan(0);
  writeFileSync(journalPath, JSON.stringify({ ...journal, entries: journal.entries.slice(0, at) }));
  migrate(db, { migrationsFolder: older });
}

beforeEach(() => {
  directory = mkdtempSync(path.join(tmpdir(), 'team-writes-upgrade-'));
  db = createDb(':memory:');
});
afterEach(() => {
  setTeamWritesReady(undefined);
  db.$client.close();
  rmSync(directory, { recursive: true, force: true });
});

it('comes up off on an account that already writes back, and stays off once it is ready', () => {
  migrateToJustBefore('_team_writes');
  db.$client
    .prepare(
      `INSERT INTO connector_provider_instances
         (id, type, mode, display_name, custody, capability_json, owner_kind, owner_id, status, created_at, updated_at)
       VALUES ('provider-a', 'fake', 'byo', 'Fake', 'self-host', '{}', 'local_install', 'install-a', 'available', ?, ?)`
    )
    .run(NOW, NOW);
  db.$client
    .prepare(
      `INSERT INTO connections
         (id, provider_instance_id, external_account_ref, toolkit, label, status, lifecycle_state, writes_back_unasked, created_at, updated_at)
       VALUES ('tracker', 'provider-a', 'ref-tracker', 'linear', 'Work', 'active', 'connected', 1, ?, ?)`
    )
    .run(NOW, NOW);

  runMigrations(db);
  setTeamWritesReady(() => true);

  const store = connectionWriteSwitches(db);
  // The switch the owner did turn on is kept, and never stands in for this one.
  expect(store.readWritesBack(OWNER, 'tracker')).toMatchObject({ writesBackUnasked: true });
  expect(store.readTeamWritesState(OWNER, 'tracker')).toMatchObject({
    supported: true,
    ready: true,
    teamWritesUnasked: false,
    teamWritesConfirmedAt: null,
  });
  expect(teamWritesConfirmedFor(db, 'tracker')).toBe(false);
  expect(db.select().from(connections).get()).toMatchObject({ teamWritesConfirmedAt: null });

  store.setTeamWritesConfirmed(OWNER, 'tracker', true, new Date(NOW));
  expect(teamWritesConfirmedFor(db, 'tracker')).toBe(true);
});
