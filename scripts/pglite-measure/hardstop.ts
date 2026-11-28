/**
 * Hard-stop check (architect's ruling 2): N single-row commits, each awaited; right after the
 * last returns, the parent stops this process with signal 9; the store is opened again and the
 * rows counted. `child` mode writes; the default mode drives every setting and N.
 *
 *   tsx hardstop.ts <folder>            run A, B, C, D (and E when supported) and SQLite
 */
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openStore, type SyncSetting } from './store.ts';

const requireFromDb = createRequire(new URL('../../packages/db/package.json', import.meta.url));

async function child(kind: string, folder: string, n: number): Promise<void> {
  if (kind === 'sqlite') {
    const Database = requireFromDb('better-sqlite3');
    const db = new Database(join(folder, 'store.db'));
    db.pragma('journal_mode = WAL');
    db.pragma('synchronous = NORMAL');
    db.exec('CREATE TABLE IF NOT EXISTS t(id INTEGER)');
    const insert = db.prepare('INSERT INTO t VALUES (?)');
    for (let i = 0; i < n; i += 1) insert.run(i);
  } else {
    const { db } = await openStore(join(folder, 'pg'), kind as SyncSetting);
    await db.exec('CREATE TABLE IF NOT EXISTS t(id int)');
    await db.exec('CHECKPOINT');
    process.stdout.write('ready\n');
    await new Promise<void>((resolve) => process.stdin.once('data', () => resolve()));
    for (let i = 0; i < n; i += 1) await db.query('INSERT INTO t VALUES ($1)', [i]);
  }
  process.stdout.write('acked\n');
  setInterval(() => undefined, 1_000);
}

async function count(kind: string, folder: string): Promise<number> {
  if (kind === 'sqlite') {
    const Database = requireFromDb('better-sqlite3');
    const db = new Database(join(folder, 'store.db'));
    const rows = (db.prepare('SELECT count(*) AS c FROM t').get() as { c: number }).c;
    db.close();
    return rows;
  }
  const { db } = await openStore(join(folder, 'pg'), 'A');
  const rows = Number(
    (await db.query<{ c: string }>('SELECT count(*)::int AS c FROM t')).rows[0].c
  );
  await db.close();
  return rows;
}

async function once(kind: string, base: string, n: number) {
  const folder = join(base, `${kind}-${n}`);
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true });
  // Node itself, not the tsx wrapper, so signal 9 reaches the process that holds the store.
  const proc = spawn(
    process.execPath,
    ['--import', 'tsx', fileURLToPath(import.meta.url), 'child', kind, folder, String(n)],
    {
      stdio: ['pipe', 'pipe', 'inherit'],
    }
  );
  await new Promise<void>((resolve, reject) => {
    proc.stdout.on('data', (chunk: Buffer) => {
      const text = chunk.toString();
      if (text.includes('ready')) proc.stdin.write('go\n');
      if (text.includes('acked')) {
        // Process of our own, by its PID.
        process.kill(proc.pid!, 'SIGKILL');
        resolve();
      }
    });
    proc.on('exit', (code, signal) => {
      if (signal !== 'SIGKILL') reject(new Error(`child exited ${code} ${signal}`));
    });
  });
  await new Promise((resolve) => proc.once('exit', resolve));
  const after = await count(kind, folder);
  rmSync(folder, { recursive: true, force: true });
  return { kind, acknowledged: n, after, lost: n - after };
}

const [mode, ...rest] = process.argv.slice(2);
if (mode === 'child') await child(rest[0], rest[1], Number(rest[2]));
else {
  const base = mode;
  const kinds = (process.env.HARDSTOP_KINDS ?? 'A,B,C,D,sqlite').split(',');
  for (const kind of kinds)
    for (const n of [1, 20, 200]) console.log(JSON.stringify(await once(kind, base, n)));
}
