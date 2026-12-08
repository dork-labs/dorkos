/**
 * The desktop app's data-update hook, over real databases: told only when a
 * migration is pending, told before the pre-migration snapshot starts, and never
 * able to stop a boot.
 */
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDb, readMigrationState, runMigrations } from '@dorkos/db';
import {
  DESKTOP_MIGRATION_PHASE,
  beginMigrationPhase,
  snapshotInMigrationPhase,
  type MigrationPhaseEvent,
} from '../boot-upgrades/migration-phase.js';

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

/** A scope holding a hook that records what it is told, and what `onEvent` saw. */
function recordingScope(onEvent: () => unknown = () => undefined) {
  const events: Array<MigrationPhaseEvent & { saw: unknown }> = [];
  const scope = {
    [DESKTOP_MIGRATION_PHASE]: (e: MigrationPhaseEvent) => events.push({ ...e, saw: onEvent() }),
  };
  return { scope, events };
}

describe('beginMigrationPhase', () => {
  it('tells the hook around pending migrations, and stays quiet when none are', () => {
    const db = createDb(':memory:');
    const pending = readMigrationState(db).pending.length;
    expect(pending).toBeGreaterThan(0);

    const first = recordingScope();
    const end = beginMigrationPhase(db, first.scope);
    runMigrations(db);
    end();
    end();
    expect(first.events).toEqual([
      { phase: 'start', pending, saw: undefined },
      { phase: 'end', pending, saw: undefined },
    ]);

    const second = recordingScope();
    beginMigrationPhase(db, second.scope)();
    expect(second.events).toEqual([]);
  });

  it('never throws when the hook does', () => {
    const db = createDb(':memory:');
    const scope = {
      [DESKTOP_MIGRATION_PHASE]: () => {
        throw new Error('made-up hook failure');
      },
    };

    expect(() => beginMigrationPhase(db, scope)()).not.toThrow();
  });
});

describe('snapshotInMigrationPhase', () => {
  it('tells the hook before the snapshot is written', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'migration-phase-'));
    tempDirs.push(home);
    const db = createDb(path.join(home, 'dork.db'));
    runMigrations(db);
    // Forget the newest migration, so this install has data and an update owed.
    db.$client
      .prepare(
        'DELETE FROM __drizzle_migrations WHERE created_at = (SELECT MAX(created_at) FROM __drizzle_migrations)'
      )
      .run();
    const pending = readMigrationState(db).pending.length;
    expect(pending).toBeGreaterThan(0);
    const backups = path.join(home, 'backups');
    const { scope, events } = recordingScope(() =>
      fs.existsSync(backups) ? fs.readdirSync(backups) : []
    );

    const { snapshot, endMigrationPhase } = snapshotInMigrationPhase(db, { dir: backups }, scope);

    expect(snapshot).not.toBeNull();
    expect(fs.existsSync(snapshot!)).toBe(true);
    // Nothing in the backups folder yet when the hook heard `start`.
    expect(events).toEqual([{ phase: 'start', pending, saw: [] }]);
    endMigrationPhase();
    expect(events.map((e) => e.phase)).toEqual(['start', 'end']);
    db.$client.close();
  });
});
