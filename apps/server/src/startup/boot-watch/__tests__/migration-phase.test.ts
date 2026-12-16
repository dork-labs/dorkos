/**
 * The boot's data update, over real databases and the real worker: the hook
 * hears start, the four steps, heartbeats and the end (or the failure), the log
 * carries QA's lines, a first start reports quietly (no backup step, marked
 * `firstBoot`), and a start with nothing to update names only its last two
 * steps, uncounted.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDb, migrationsFolder, runMigrations } from '@dorkos/db';
import { logger } from '../../../lib/logger.js';
import {
  DESKTOP_MIGRATION_PHASE,
  dataUpdateSteps,
  testStopAfterStep,
  updateDataOnBoot,
  type MigrationPhaseEvent,
} from '../migration-phase.js';

const tempDirs: string[] = [];

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

/** A scope holding a hook that records what it is told. */
function recordingScope() {
  const events: MigrationPhaseEvent[] = [];
  return {
    scope: { [DESKTOP_MIGRATION_PHASE]: (e: MigrationPhaseEvent) => events.push(e) },
    events,
  };
}

/** The shipped migrations, the last `drop` left out, optionally with a broken last one. */
function migrationsWithout(home: string, drop: number, broken = false): string {
  const folder = path.join(home, `migrations-${drop}-${broken}`);
  fs.cpSync(migrationsFolder(), folder, { recursive: true });
  const journalPath = path.join(folder, 'meta', '_journal.json');
  const journal = JSON.parse(fs.readFileSync(journalPath, 'utf8')) as {
    entries: Array<{ tag: string }>;
  };
  journal.entries = journal.entries.slice(0, journal.entries.length - drop);
  fs.writeFileSync(journalPath, JSON.stringify(journal));
  if (broken) {
    fs.writeFileSync(
      path.join(folder, `${journal.entries.at(-1)!.tag}.sql`),
      'SELECT * FROM no_such_table;'
    );
  }
  return folder;
}

/** An install two migrations behind this build, with its paths. */
function olderInstall() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'migration-phase-'));
  tempDirs.push(home);
  const dbPath = path.join(home, 'dork.db');
  const db = createDb(dbPath);
  runMigrations(db, migrationsWithout(home, 2));
  const tags = (
    JSON.parse(fs.readFileSync(path.join(migrationsFolder(), 'meta', '_journal.json'), 'utf8')) as {
      entries: Array<{ tag: string }>;
    }
  ).entries.map((entry) => entry.tag);
  return { home, db, dbPath, backupsDir: path.join(home, 'backups'), newest: tags.slice(-2) };
}

describe('updateDataOnBoot', () => {
  it('reports the four steps, a heartbeat and the end, and logs each migration', async () => {
    const { db, dbPath, backupsDir, newest } = olderInstall();
    const { scope, events } = recordingScope();
    const info = vi.spyOn(logger, 'info');
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });

    const update = updateDataOnBoot({ db, dbPath, backupsDir, scope });
    vi.advanceTimersByTime(5_000);
    await update;
    dataUpdateSteps.starting();
    dataUpdateSteps.finished();
    // Once over, the boot's later calls tell nobody anything.
    dataUpdateSteps.failed(new Error('too late'));

    expect(events.map((e) => (e.phase === 'heartbeat' ? { phase: 'heartbeat' } : e))).toEqual([
      { phase: 'start', pending: 2, total: 4, firstBoot: false },
      { phase: 'step', step: 1, total: 4, name: 'backup' },
      { phase: 'step', step: 2, total: 4, name: 'update' },
      { phase: 'heartbeat' },
      { phase: 'in-worker' },
      { phase: 'updated' },
      { phase: 'step', step: 3, total: 4, name: 'check-chats' },
      { phase: 'step', step: 4, total: 4, name: 'start' },
      { phase: 'end' },
    ]);
    const lines = info.mock.calls.map(([line]) => String(line));
    expect(lines).toEqual(
      expect.arrayContaining([
        '[DB] backup started',
        expect.stringMatching(/^\[DB\] backup done \(\d+\.\ds\)$/),
        `[DB] migration 2/3 ${newest[0]} started`,
        expect.stringMatching(
          new RegExp(`^\\[DB\\] migration 3/3 ${newest[1]} done \\(\\d+\\.\\ds\\)$`)
        ),
        expect.stringMatching(/^\[DB\] data update done \(\d+\.\ds\)$/),
      ])
    );
    expect(db.$client.prepare('SELECT count(*) AS n FROM __drizzle_migrations').get()).toEqual({
      n: tags().length,
    });
    db.$client.close();
  });

  it('takes one snapshot before migrating, and none on a start with nothing pending', async () => {
    const { db, dbPath, backupsDir, newest } = olderInstall();
    const input = { db, dbPath, backupsDir, scope: {} };

    await updateDataOnBoot(input);

    const copies = preMigrationCopies(backupsDir);
    expect(copies).toHaveLength(1);
    expect(copies[0]).toMatch(new RegExp(`^dork-auto-\\d{8}-\\d{6}-pre-${newest[0]}\\.db$`));
    // The copy holds the state before the update: two migrations short.
    const copy = createDb(path.join(backupsDir, copies[0]!));
    expect(copy.$client.prepare('SELECT count(*) AS n FROM __drizzle_migrations').get()).toEqual({
      n: tags().length - 2,
    });
    copy.$client.close();

    await updateDataOnBoot(input);

    expect(preMigrationCopies(backupsDir)).toEqual(copies);
    db.$client.close();
  });

  it('tells the hook which step and migration failed, and throws with nothing changed', async () => {
    const { home, db, dbPath, backupsDir, newest } = olderInstall();
    const { scope, events } = recordingScope();
    const error = vi.spyOn(logger, 'error');

    await expect(
      updateDataOnBoot({
        db,
        dbPath,
        backupsDir,
        scope,
        migrationsFolder: migrationsWithout(home, 0, true),
      })
    ).rejects.toMatchObject({ name: 'DataUpdateFailedError', step: 3, total: 3 });

    expect(events.at(-1)).toEqual({
      phase: 'failed',
      step: 2,
      total: 4,
      error: expect.stringMatching(/no_such_table/),
      changed: false,
      // The second of the two pending migrations, for Copy details and the CLI.
      migration: { index: 2, total: 2, tag: newest[1] },
    });
    expect(String(error.mock.calls.at(-1)?.[0])).toMatch(
      new RegExp(`^\\[DB\\] data update failed at step 2/4: .*\\(migration 2/2 ${newest[1]}\\)$`)
    );
    // Nothing reached step 3, so a boot failure after this says nothing more.
    dataUpdateSteps.failed(new Error('boot stopped'));
    expect(events.at(-1)).toMatchObject({ phase: 'failed', step: 2 });
    expect(db.$client.prepare('SELECT count(*) AS n FROM __drizzle_migrations').get()).toEqual({
      n: tags().length - 2,
    });
    db.$client.close();
  });

  it('reports a first start with no backup step, marked firstBoot, then nothing more', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'migration-phase-'));
    tempDirs.push(home);
    const db = createDb(path.join(home, 'dork.db'));
    const { scope, events } = recordingScope();
    const input = {
      db,
      dbPath: path.join(home, 'dork.db'),
      backupsDir: path.join(home, 'backups'),
      scope,
    };
    const all = tags();

    await updateDataOnBoot(input);
    dataUpdateSteps.starting();
    dataUpdateSteps.failed(new Error('port in use'));

    expect(events[0]).toEqual({
      phase: 'start',
      pending: all.length,
      total: 4,
      firstBoot: true,
    });
    expect(events.filter((e) => e.phase === 'step').map((e) => e.name)).toEqual([
      'update',
      'check-chats',
      'start',
    ]);
    // A failure after the data was updated says so.
    expect(events.at(-1)).toEqual({
      phase: 'failed',
      step: 4,
      total: 4,
      error: 'port in use',
      changed: true,
    });
    expect(fs.existsSync(path.join(home, 'backups'))).toBe(false);
    expect(db.$client.prepare('SELECT count(*) AS n FROM __drizzle_migrations').get()).toEqual({
      n: all.length,
    });

    db.$client.close();
  });

  it('names steps 3 and 4 of a start with nothing to update, and where it failed', async () => {
    const { db, dbPath, backupsDir } = olderInstall();
    const input = { db, dbPath, backupsDir, scope: {} };
    await updateDataOnBoot(input);
    const { scope, events } = recordingScope();

    await updateDataOnBoot({ ...input, scope });
    dataUpdateSteps.starting();
    dataUpdateSteps.failed(new Error('port in use'));
    // A clean start ends with nothing to say.
    await updateDataOnBoot({ ...input, scope });
    dataUpdateSteps.finished();

    expect(events).toEqual([
      { phase: 'boot-step', name: 'check-chats' },
      { phase: 'boot-step', name: 'start' },
      { phase: 'boot-failed', name: 'start', error: 'port in use' },
      { phase: 'boot-step', name: 'check-chats' },
    ]);
    db.$client.close();
  });

  it('migrates a first start on this thread, quietly, when nobody installed a hook', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'migration-phase-'));
    tempDirs.push(home);
    const db = createDb(path.join(home, 'dork.db'));

    await updateDataOnBoot({
      db,
      dbPath: path.join(home, 'dork.db'),
      backupsDir: path.join(home, 'backups'),
      scope: {},
    });

    expect(db.$client.prepare('SELECT count(*) AS n FROM __drizzle_migrations').get()).toEqual({
      n: tags().length,
    });
    db.$client.close();
  });
});

describe('testStopAfterStep', () => {
  it('honours the stop step only in test mode', () => {
    const warn = vi.spyOn(logger, 'warn');

    expect(
      testStopAfterStep({ DORKOS_TEST_RUNTIME: true, DORKOS_TEST_MIGRATION_STOP_AFTER_STEP: 2 })
    ).toBe(2);
    expect(warn).not.toHaveBeenCalled();
    expect(
      testStopAfterStep({ DORKOS_TEST_RUNTIME: false, DORKOS_TEST_MIGRATION_STOP_AFTER_STEP: 2 })
    ).toBeUndefined();
    expect(warn).toHaveBeenCalledWith(
      '[DB] DORKOS_TEST_MIGRATION_STOP_AFTER_STEP is ignored outside test mode'
    );
  });
});

/** The pre-migration copies in a backup folder, oldest first. */
function preMigrationCopies(backupsDir: string): string[] {
  if (!fs.existsSync(backupsDir)) return [];
  return fs
    .readdirSync(backupsDir)
    .filter((name) => /-pre-.*\.db$/.test(name))
    .sort();
}

/** Every shipped migration tag. */
function tags(): string[] {
  const journal = JSON.parse(
    fs.readFileSync(path.join(migrationsFolder(), 'meta', '_journal.json'), 'utf8')
  ) as { entries: Array<{ tag: string }> };
  return journal.entries.map((entry) => entry.tag);
}
