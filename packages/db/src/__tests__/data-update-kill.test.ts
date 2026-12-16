/**
 * Killing DorkOS in the middle of a data update loses nothing (the brief's
 * done-criterion). A real process runs a real update, in its worker thread, on
 * a made-up install; it is killed with SIGKILL inside a slow migration; the
 * database is then whole and exactly as it was, and the next start takes a
 * fresh backup and finishes the update.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createDb } from '../index.js';
import {
  migrationsCopy,
  olderDatabase,
  PEOPLE,
  preMigrationCopies,
  tempDir,
} from './data-update-fixtures.js';

const CHILD = fileURLToPath(new URL('./fixtures/data-update-child.ts', import.meta.url));
/** The TypeScript loader the child needs, since it runs the package's source. */
const TSX = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;

/**
 * Long enough after step 2 starts that its table and its million rows are
 * written (uncommitted, about 30 MB in the write-ahead log), well before the
 * step's two seconds are up. Killed any sooner, the test could not tell a
 * runner with one transaction from one that commits as it goes.
 */
const KILL_DELAY_MS = 600;

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

interface ChildRun {
  lines: string[];
  code: number | null;
  signal: NodeJS.Signals | null;
}

/**
 * Run the child; SIGKILL it {@link KILL_DELAY_MS} after a line matching `killAt` appears.
 *
 * @param args - The child's arguments
 * @param killAt - When to kill it, if at all
 */
function runChild(args: string[], killAt?: RegExp): Promise<ChildRun> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', TSX, CHILD, ...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const lines: string[] = [];
    let buffered = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      buffered += chunk;
      const parts = buffered.split('\n');
      buffered = parts.pop()!;
      for (const line of parts) {
        lines.push(line);
        if (killAt?.test(line)) setTimeout(() => child.kill('SIGKILL'), KILL_DELAY_MS);
      }
    });
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
    child.on('error', reject);
    child.on('exit', (code, signal) => {
      if (code !== 0 && signal === null) reject(new Error(`child failed (${code}): ${stderr}`));
      else resolve({ lines, code, signal });
    });
  });
}

/** The database as the tests judge it, opened the way the server opens it. */
function inspect(dbPath: string) {
  const db = createDb(dbPath);
  try {
    const sqlite = db.$client;
    const tables = sqlite
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`)
      .all()
      .map((row) => (row as { name: string }).name);
    return {
      integrity: sqlite.pragma('integrity_check', { simple: true }),
      foreignKeys: sqlite.pragma('foreign_key_check'),
      applied: (
        sqlite.prepare('SELECT count(*) AS n FROM __drizzle_migrations').get() as {
          n: number;
        }
      ).n,
      tables,
      people: sqlite.prepare('SELECT id, name FROM people ORDER BY id').all(),
    };
  } finally {
    db.$client.close();
  }
}

describe('a data update stopped part way', () => {
  it('survives SIGKILL inside a migration, and the next start backs up again and finishes', async () => {
    const dir = tempDir(dirs);
    const { dbPath, backupsDir } = olderDatabase(dir);
    const migrations = migrationsCopy(dir);
    const before = inspect(dbPath);

    const killed = await runChild(
      [dbPath, backupsDir, migrations],
      /^step 2\/3 0001_slow_fill started$/
    );

    expect(killed.signal).toBe('SIGKILL');
    expect(killed.lines).toContain('step 2/3 0001_slow_fill started');
    expect(killed.lines).not.toContain('step 2/3 0001_slow_fill done');
    expect(inspect(dbPath)).toEqual({
      integrity: 'ok',
      foreignKeys: [],
      applied: 1,
      tables: before.tables,
      people: PEOPLE,
    });
    const copies = preMigrationCopies(backupsDir);
    expect(copies).toHaveLength(1);
    // Pre-migration copies are named to the second.
    await new Promise((resolve) => setTimeout(resolve, 1_100));

    const again = await runChild([dbPath, backupsDir, migrations]);

    expect(again.code).toBe(0);
    expect(again.lines.slice(0, 2)).toEqual(['step 1/3 backup started', 'step 1/3 backup done']);
    expect(again.lines.at(-1)).toBe('update done');
    const now = preMigrationCopies(backupsDir);
    expect(now).toHaveLength(2);
    expect(now[0]).toBe(copies[0]);
    const after = inspect(dbPath);
    expect(after).toMatchObject({ integrity: 'ok', foreignKeys: [], applied: 3, people: PEOPLE });
    expect(after.tables).toContain('filler');
    // Two real child processes, each loading the package through tsx, a slow
    // migration with a million rows, and a 1.1 s wait between them. 15 s ran out
    // on loaded CI shards three times on Dec 15-16 while main stayed green.
  }, 60_000);

  it('ends the process at the test stop hook with nothing applied', async () => {
    const dir = tempDir(dirs);
    const { dbPath, backupsDir } = olderDatabase(dir);
    const before = inspect(dbPath);

    const stopped = await runChild([dbPath, backupsDir, migrationsCopy(dir), '2']);

    expect(stopped.signal).toBe('SIGKILL');
    // The stop lands a moment after step 2 begins, before or after its line is printed.
    expect(stopped.lines[0]).toBe('step 1/3 backup started');
    expect(stopped.lines.join('\n')).not.toMatch(/step 2\/3 .* done|update done/);
    expect(inspect(dbPath)).toEqual(before);
    expect(preMigrationCopies(backupsDir)).toHaveLength(1);
  });
});
