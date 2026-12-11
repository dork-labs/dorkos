/**
 * A data update over real files: the backup step, then the migrations in a
 * worker thread, reported step by step; a retry after a failed update reuses
 * the backup it already has; and a disk without room refuses before writing.
 */
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createDb } from '../index.js';
import { runDataUpdate } from '../data-update/run.js';
import { performDataUpdate, type DataUpdateEvent } from '../data-update/perform.js';
import {
  migrationsCopy,
  olderDatabase,
  PEOPLE,
  preMigrationCopies,
  tempDir,
} from './data-update-fixtures.js';

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

/** The step lines an update reported. */
function stepLines(events: DataUpdateEvent[]): string[] {
  return events.flatMap((event) => {
    if (event.type === 'step-start') return [`${event.step}/${event.total} ${event.name} started`];
    if (event.type === 'step-done') {
      return [`${event.step}/${event.total} ${event.name} ${event.reused ? 'reused' : 'done'}`];
    }
    return [];
  });
}

describe('runDataUpdate', () => {
  it('backs up, then migrates in a worker, step by step, and the open connection sees it', async () => {
    const dir = tempDir(dirs);
    const { dbPath, backupsDir } = olderDatabase(dir);
    const migrationsFolder = migrationsCopy(dir, { quick: true });
    const main = createDb(dbPath);
    const events: DataUpdateEvent[] = [];
    const warnings: string[] = [];

    const result = await runDataUpdate(
      { dbPath, backupsDir, migrationsFolder },
      (event) => events.push(event),
      { warn: (message) => warnings.push(message) }
    );

    expect(warnings).toEqual([]);
    expect(stepLines(events)).toEqual([
      '1/3 backup started',
      '1/3 backup done',
      '2/3 0001_slow_fill started',
      '2/3 0001_slow_fill done',
      '3/3 0002_people_note started',
      '3/3 0002_people_note done',
    ]);
    expect(result).toMatchObject({ total: 3, reused: false });
    expect(preMigrationCopies(backupsDir)).toEqual([path.basename(result.snapshot!)]);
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
    const { dbPath, backupsDir } = olderDatabase(dir);
    const warnings: string[] = [];

    const result = await runDataUpdate(
      { dbPath, backupsDir, migrationsFolder: migrationsCopy(dir, { quick: true }) },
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

  it('reuses the backup when a failed update left the database as it was', async () => {
    const dir = tempDir(dirs);
    const { dbPath, backupsDir } = olderDatabase(dir);
    const failing = migrationsCopy(dir, { quick: true, failLast: true });

    await expect(
      runDataUpdate({ dbPath, backupsDir, migrationsFolder: failing }, () => {})
    ).rejects.toMatchObject({ step: 3, total: 3, message: expect.stringMatching(/no_such_table/) });
    const [first] = preMigrationCopies(backupsDir);
    expect(first).toBeDefined();

    // A second start, some seconds later.
    const events: DataUpdateEvent[] = [];
    const result = await runDataUpdate(
      { dbPath, backupsDir, migrationsFolder: migrationsCopy(dir, { quick: true }) },
      (event) => events.push(event)
    );

    expect(result).toMatchObject({ reused: true, snapshot: path.join(backupsDir, first!) });
    expect(stepLines(events).slice(0, 2)).toEqual(['1/3 backup started', '1/3 backup reused']);
    expect(preMigrationCopies(backupsDir)).toEqual([first]);
  });

  it('takes a new backup when the database changed since the last one', async () => {
    const dir = tempDir(dirs);
    const { dbPath, backupsDir } = olderDatabase(dir);
    const failing = migrationsCopy(dir, { quick: true, failLast: true });
    await expect(
      runDataUpdate({ dbPath, backupsDir, migrationsFolder: failing }, () => {})
    ).rejects.toThrow();
    const db = createDb(dbPath);
    db.$client.prepare(`INSERT INTO people (id, name) VALUES (4, 'Di Madeup')`).run();
    db.$client.close();
    // Pre-migration copies are named to the second.
    await new Promise((resolve) => setTimeout(resolve, 1_100));

    const result = await runDataUpdate(
      { dbPath, backupsDir, migrationsFolder: migrationsCopy(dir, { quick: true }) },
      () => {}
    );

    expect(result.reused).toBe(false);
    expect(preMigrationCopies(backupsDir)).toHaveLength(2);
  });
});

describe('performDataUpdate', () => {
  it('refuses before writing anything when the disk has no room, naming the GB to free', () => {
    const dir = tempDir(dirs);
    const { dbPath, backupsDir } = olderDatabase(dir);
    const size = fs.statSync(dbPath).size;
    // 1.5 GB short of two database sizes plus the 1 GB margin.
    const free = 2 * size + 1_000_000_000 - 1_500_000_000;
    const events: DataUpdateEvent[] = [];

    let thrown: unknown;
    try {
      performDataUpdate(
        { dbPath, backupsDir, migrationsFolder: migrationsCopy(dir, { quick: true }) },
        (event) => events.push(event),
        { readFreeSpace: () => ({ bavail: free, bsize: 1 }) }
      );
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toMatchObject({
      step: 1,
      total: 3,
      forOperator: true,
      message:
        'Not enough free disk space to update your data. Free up 2 GB and start DorkOS again.',
    });
    expect(stepLines(events)).toEqual(['1/3 backup started']);
    expect(preMigrationCopies(backupsDir)).toEqual([]);
    const db = createDb(dbPath);
    expect(db.$client.prepare('SELECT count(*) AS n FROM __drizzle_migrations').get()).toEqual({
      n: 1,
    });
    db.$client.close();
  });
});
