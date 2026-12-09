/**
 * A process killed in the middle of emptying a snapshot (DOR-4001, Security
 * M1 on #3569): a real child process takes a real snapshot of each kind and is
 * SIGKILLed after the scrub's DELETE has run but before it commits, leaving a
 * hot journal that would roll the text back. New completed snapshots must not
 * hold the text, then or after, and the next boot sweeps managed partials.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDb, runMigrations, type Db } from '../index.js';
import { snapshotBeforeMigrations, snapshotDaily } from '../backup.js';

const MARKER = 'made-up-marker-oat-milk-only';
const PACKAGE = resolve(__dirname, '../..');
const TSX = resolve(PACKAGE, '../../node_modules/.bin/tsx');
/** New completed filenames; a partial must never be exposed under these names. */
const SNAPSHOT_NAME = /^(?:dork-auto-\d{8}-\d{6}-pre-.+|dork-auto-\d{8}-daily)\.db$/;

/**
 * Die the instant the scrub's DELETE has run uncommitted. Preloaded with
 * `--require`, so it also patches the driver inside the daily snapshot's scrub
 * worker, which loads its own copy of it.
 */
const KILL_MID_SCRUB = `
const Database = require(${JSON.stringify(createRequire(join(PACKAGE, 'package.json')).resolve('better-sqlite3'))});
const exec = Database.prototype.exec;
Database.prototype.exec = function (sql) {
  if (/^DELETE FROM turn_context_bodies/.test(sql)) {
    exec.call(this, 'BEGIN');
    exec.call(this, sql);
    process.kill(process.pid, 'SIGKILL');
  }
  return exec.call(this, sql);
};
`;

/** The child: take one snapshot of the given kind. */
const CHILD = `
import { createRequire } from 'node:module';
const require = createRequire(${JSON.stringify(join(PACKAGE, 'src/backup.ts'))});
const Database = require('better-sqlite3');
const [kind, src, dir] = process.argv.slice(2);
const backup = await import(${JSON.stringify(join(PACKAGE, 'src/backup.ts'))});
const sqlite = new Database(src);
if (kind === 'pre') backup.snapshotSqlite(sqlite, dir + '/dork-auto-20261108-000000-pre-0001_made_up.db');
else await backup.snapshotSqliteInSteps(sqlite, dir + '/dork-auto-20261108-daily.db');
console.log('survived');
`;

let dir: string;
let db: Db;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'snapshot-scrub-crash-'));
  db = createDb(join(dir, 'dork.db'));
  runMigrations(db);
  const insert = db.$client.prepare(
    'INSERT INTO turn_context_bodies (hash, body, created_at) VALUES (?, ?, ?)'
  );
  for (let i = 0; i < 50; i++) insert.run(`h${i}`, `${MARKER} ${i}`, '2026-11-08T00:00:00.000Z');
  db.$client.pragma('wal_checkpoint(TRUNCATE)');
  writeFileSync(join(dir, 'child.mts'), CHILD);
  writeFileSync(join(dir, 'kill-mid-scrub.cjs'), KILL_MID_SCRUB);
});

afterEach(() => {
  db.$client.close();
  rmSync(dir, { recursive: true, force: true });
});

/** Which files in the folder hold the marker in their raw bytes. */
function holdingMarker(folder: string): string[] {
  return readdirSync(folder).filter((name) =>
    readFileSync(join(folder, name)).includes(Buffer.from(MARKER))
  );
}

describe.each(['pre', 'daily'])('a %s snapshot killed mid-scrub', (kind) => {
  it('leaves no snapshot-named file holding the text, and the next boot removes the rest', async () => {
    const backups = join(dir, 'backups');
    const preload = ['--require', join(dir, 'kill-mid-scrub.cjs')];
    const child = spawnSync(
      TSX,
      [...preload, join(dir, 'child.mts'), kind, join(dir, 'dork.db'), backups],
      { encoding: 'utf8', timeout: 60_000 }
    );
    // It really died mid-scrub, not after. Through the tsx wrapper a SIGKILLed
    // child shows as exit 137 (128 + 9); run bare it shows as the signal.
    expect(child.signal === 'SIGKILL' || child.status === 137, child.stderr).toBe(true);
    expect(child.stdout).not.toContain('survived');

    const left = readdirSync(backups);
    expect(left.some((name) => name.endsWith('.partial'))).toBe(true);
    expect(left.filter((name) => SNAPSHOT_NAME.test(name))).toEqual([]);

    // The next boot: the pre-migration check runs, then the day's snapshot.
    snapshotBeforeMigrations(db, { dir: backups });
    await snapshotDaily(db, { dir: backups, now: new Date('2026-11-09T12:00:00Z') });

    expect(readdirSync(backups).filter((name) => name.includes('.partial'))).toEqual([]);
    expect(holdingMarker(backups)).toEqual([]);
  });
});
