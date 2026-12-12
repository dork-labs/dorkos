/**
 * A data update's migrations over real files: in a worker thread, numbered
 * after the caller's backup step and reported step by step; on this thread when
 * the build has no worker; and refused before any migration when the disk has
 * no room. The backup copy itself is the caller's (`snapshotBeforeMigrations`).
 */
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createDb } from '../index.js';
import { runDataUpdate } from '../data-update/run.js';
import { performDataUpdate, type DataUpdateEvent } from '../data-update/perform.js';
import { migrationsCopy, olderDatabase, PEOPLE, tempDir } from './data-update-fixtures.js';

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

/** The step lines an update reported. */
function stepLines(events: DataUpdateEvent[]): string[] {
  return events.map(
    (event) =>
      `${event.step}/${event.total} ${event.name} ${event.type === 'step-start' ? 'started' : 'done'}`
  );
}

describe('runDataUpdate', () => {
  it('migrates in a worker after the backup step, step by step, and the open connection sees it', async () => {
    const dir = tempDir(dirs);
    const { dbPath } = olderDatabase(dir);
    const migrationsFolder = migrationsCopy(dir, { quick: true });
    const main = createDb(dbPath);
    const events: DataUpdateEvent[] = [];
    const warnings: string[] = [];

    const result = await runDataUpdate(
      { dbPath, migrationsFolder, afterBackup: true },
      (event) => events.push(event),
      { warn: (message) => warnings.push(message) }
    );

    expect(warnings).toEqual([]);
    expect(stepLines(events)).toEqual([
      '2/3 0001_slow_fill started',
      '2/3 0001_slow_fill done',
      '3/3 0002_people_note started',
      '3/3 0002_people_note done',
    ]);
    expect(result).toEqual({ total: 3 });
    expect(main.$client.prepare('SELECT id, name, note FROM people ORDER BY id').all()).toEqual(
      PEOPLE.map((person) => ({ ...person, note: null }))
    );
    expect(main.$client.prepare('SELECT count(*) AS n FROM __drizzle_migrations').get()).toEqual({
      n: 3,
    });
    main.$client.close();
  });

  it('runs on this thread, with a warning, when the build has no worker', async () => {
    const dir = tempDir(dirs);
    const { dbPath } = olderDatabase(dir);
    const warnings: string[] = [];

    const result = await runDataUpdate(
      { dbPath, migrationsFolder: migrationsCopy(dir, { quick: true }), afterBackup: true },
      () => {},
      {
        moduleUrl: pathToFileURL(path.join(dir, 'server', 'index.js')).href,
        warn: (m) => warnings.push(m),
      }
    );

    expect(result.total).toBe(3);
    expect(warnings).toEqual([
      '[DB] the data update worker is not in this build, so the data update runs on the main thread',
    ]);
  });

  it('names the failing step and migration, and rolls every migration back', async () => {
    const dir = tempDir(dirs);
    const { dbPath } = olderDatabase(dir);
    const failing = migrationsCopy(dir, { quick: true, failLast: true });

    await expect(
      runDataUpdate({ dbPath, migrationsFolder: failing, afterBackup: true }, () => {})
    ).rejects.toMatchObject({
      step: 3,
      total: 3,
      message: expect.stringMatching(/no_such_table/),
      migration: { index: 2, total: 2, tag: '0002_people_note' },
    });

    const db = createDb(dbPath);
    expect(db.$client.prepare('SELECT count(*) AS n FROM __drizzle_migrations').get()).toEqual({
      n: 1,
    });
    db.$client.close();
  });
});

describe('performDataUpdate', () => {
  it('refuses before any migration when the disk has no room, naming the GB to free', () => {
    const dir = tempDir(dirs);
    const { dbPath } = olderDatabase(dir);
    const size = fs.statSync(dbPath).size;
    // 1.5 GB short of the database's size plus the 1 GB margin.
    const free = size + 1_000_000_000 - 1_500_000_000;
    const events: DataUpdateEvent[] = [];

    let thrown: unknown;
    try {
      performDataUpdate(
        { dbPath, migrationsFolder: migrationsCopy(dir, { quick: true }), afterBackup: true },
        (event) => events.push(event),
        { readFreeSpace: () => ({ bavail: free, bsize: 1 }) }
      );
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toMatchObject({
      step: 2,
      total: 3,
      forOperator: true,
      message: 'Not enough free disk space to update your data. Free up 2 GB, then try again.',
      migration: undefined,
    });
    expect(events).toEqual([]);
    const db = createDb(dbPath);
    expect(db.$client.prepare('SELECT count(*) AS n FROM __drizzle_migrations').get()).toEqual({
      n: 1,
    });
    db.$client.close();
  });
});
