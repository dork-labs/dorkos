/**
 * Behaviour 5: a backup taken while writes run restores to a consistent store. A writer posts
 * without pause; mid-way a backup is taken (PGlite: CHECKPOINT, then dumpDataDir, under the
 * stand-in's lock; Postgres: pg_dump in the container); writing stops; the backup is restored
 * into a fresh store and checked. No existing test covers this (rehearse-backup-restore.mjs
 * stops the server first).
 */
import { execFile, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { PGlite } from '@electric-sql/pglite';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { registerStore, unregisterStore } from '../pg-on-pglite.ts';
import {
  addChannel,
  loadFixture,
  post,
  POSTGRES_ADMIN_URL,
  startSpace,
  type Fixture,
  type RunningSpace,
} from '../space-harness.ts';
import { BACKEND, freePort, record } from './backend.ts';
import { checkStore } from './store-checks.ts';

const CONTAINER = process.env.PGLITE_MEASURE_PG_CONTAINER ?? 'pglite-measure-pg17';
const run = promisify(execFile);

let space: RunningSpace;
let fixture: Fixture;
let channels: string[];

beforeAll(async () => {
  space = await startSpace({ backend: BACKEND, port: await freePort() });
  fixture = await loadFixture(space, 4);
  channels = [fixture.channelId, await addChannel(space, fixture, 'backups')];
});
afterAll(async () => {
  await space.stop();
});

/** Take a backup; resolve with a function that restores it and returns a pool on the copy. */
async function backup(): Promise<() => Promise<{ pool: Pool; close(): Promise<void> }>> {
  if (BACKEND === 'pglite') {
    const held = await space.pool.connect();
    let dump: Blob;
    try {
      await space.db!.exec('CHECKPOINT');
      dump = await space.db!.dumpDataDir('none');
    } finally {
      held.release();
    }
    return async () => {
      const dir = mkdtempSync(join(tmpdir(), 'pglite-measure-restore-'));
      const copy = await PGlite.create(join(dir, 'pg'), { loadDataDir: dump });
      const url = 'postgres://restore@restore.invalid:5432/copy';
      registerStore(url, copy);
      const pool = new Pool({ connectionString: url });
      return {
        pool,
        async close() {
          await pool.end();
          unregisterStore(url);
          await copy.close();
          rmSync(dir, { recursive: true, force: true });
        },
      };
    };
  }
  const name = new URL(space.databaseUrl).pathname.slice(1);
  const { stdout } = await run(
    'docker',
    ['exec', CONTAINER, 'pg_dump', '-U', 'postgres', '-Fc', name],
    { encoding: 'buffer', maxBuffer: 1 << 28 }
  );
  return async () => {
    const copyName = `${name}_copy`;
    const admin = new Pool({ connectionString: POSTGRES_ADMIN_URL });
    await admin.query(`CREATE DATABASE ${copyName}`);
    await admin.end();
    await new Promise<void>((resolve, reject) => {
      const restore = spawn('docker', [
        'exec',
        '-i',
        CONTAINER,
        'pg_restore',
        '-U',
        'postgres',
        '--no-owner',
        '-d',
        copyName,
      ]);
      restore.on('exit', (code) =>
        code === 0 ? resolve() : reject(new Error(`pg_restore ${code}`))
      );
      restore.stdin.end(stdout);
    });
    const url = new URL(POSTGRES_ADMIN_URL);
    url.pathname = `/${copyName}`;
    const pool = new Pool({ connectionString: url.toString() });
    return { pool, close: () => pool.end() };
  };
}

describe(`backup during writes on ${BACKEND}`, () => {
  it('restores a backup taken mid-write to a consistent store', async () => {
    let acked = 0;
    let writing = true;
    let inFlight = false;
    const writer = (async () => {
      let n = 0;
      while (writing) {
        inFlight = true;
        const answer = await post(
          space,
          fixture,
          channels[n % 2],
          fixture.writers[n % 4].token,
          `Maya backup note ${n}`
        );
        inFlight = false;
        if (answer.status !== 201) throw new Error(`post answered ${answer.status}`);
        acked += 1;
        n += 1;
      }
    })();
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    const ackedAtStart = acked;
    const startedAt = Date.now();
    const restore = await backup();
    const backupMs = Date.now() - startedAt;
    const ackedAtEnd = acked;
    const maybeCommitted = inFlight ? 1 : 0;
    await new Promise((resolve) => setTimeout(resolve, 500));
    writing = false;
    await writer;
    const copy = await restore();
    try {
      const check = await checkStore(copy.pool);
      record(
        `backup took ${backupMs} ms; acked ${ackedAtStart} at start, ${ackedAtEnd} at end; copy holds ${check.entries}`
      );
      expect(check.problems).toEqual([]);
      expect(check.entries).toBeGreaterThanOrEqual(ackedAtStart);
      expect(check.entries).toBeLessThanOrEqual(ackedAtEnd + maybeCommitted);
      expect(ackedAtStart).toBeGreaterThan(10);
    } finally {
      await copy.close();
    }
  });
});
