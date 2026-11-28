/** The backend a behaviour test runs on, from PGLITE_MEASURE_BACKEND (see ../vitest.config.ts). */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PGlite } from '@electric-sql/pglite';
import { Pool } from 'pg';
import { registerStore, unregisterStore } from '../pg-on-pglite.ts';
import { POSTGRES_ADMIN_URL, PGLITE_URL, type Backend } from '../space-harness.ts';
import { openStore } from '../store.ts';

/** The backend of this run. */
export const BACKEND = (process.env.PGLITE_MEASURE_BACKEND ?? 'pglite') as Backend;

/** A free port for one test's space app; never 4242, 6242, 6241 or 6481. */
let nextPort = Number(process.env.PGLITE_MEASURE_PORT_BASE ?? 7810);
export function freePort(): number {
  nextPort += 1;
  return nextPort;
}

/** An empty database on this backend, with a URL the space code's `pg` reaches. */
export async function emptyDatabase(): Promise<{
  url: string;
  db?: PGlite;
  drop(): Promise<void>;
}> {
  if (BACKEND === 'pglite') {
    const dir = mkdtempSync(join(tmpdir(), 'pglite-measure-types-'));
    const { db } = await openStore(join(dir, 'pg'), 'E');
    registerStore(PGLITE_URL, db);
    return {
      url: PGLITE_URL,
      db,
      async drop() {
        unregisterStore(PGLITE_URL);
        await db.close();
        rmSync(dir, { recursive: true, force: true });
      },
    };
  }
  const admin = new Pool({ connectionString: POSTGRES_ADMIN_URL });
  const name = `measure_t_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();
  const url = new URL(POSTGRES_ADMIN_URL);
  url.pathname = `/${name}`;
  return { url: url.toString(), async drop() {} };
}
