/**
 * The spike's one bundle (DOR-5402). `PGLITE_SHAPE` picks the shape:
 *
 * - `today`: the DorkOS server as it starts today.
 * - `pglite-only`: the same, plus PGlite opened on the seeded, migrated store (setting E, with its
 *   timed checkpoint), and no space app.
 * - `pglite-space`: the same, plus the whole space app in this process on `PGLITE_SPACE_PORT`.
 *
 * The store opens before the DorkOS server starts: a private space would be needed before the
 * app serves. Everything the harness needs comes from the environment the harness sets.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PGlite } from '@electric-sql/pglite';

const shape = process.env.PGLITE_SHAPE ?? 'today';
if (!['today', 'pglite-only', 'pglite-space'].includes(shape))
  throw new Error(`PGLITE_SHAPE must be today, pglite-only or pglite-space, not ${shape}`);

let db: PGlite | undefined;
let stopSpace: (() => Promise<void>) | undefined;

if (shape !== 'today') {
  const { openStore, CHECKPOINT_EVERY_MS, syncCounter } = await import('./store.ts');
  const { registerStore } = await import('./pg-on-pglite.ts');
  const { Pool } = await import('pg');
  const folder = process.env.PGLITE_STORE;
  if (!folder) throw new Error('PGLITE_STORE names the seeded PGlite folder');
  const url = 'postgres://pglite@pglite.invalid:5432/space';
  const opened = await openStore(folder, 'E');
  db = opened.db;
  registerStore(url, db);
  process.stderr.write(`[pglite-measure] store ${JSON.stringify(opened.report)}\n`);
  const pool = new Pool({ connectionString: url });
  // Setting E syncs only here. Each line: how long the checkpoint held the one session (a post
  // waits that long), the real syncs so far, and the longest gap between two real syncs.
  setInterval(() => {
    const asked = performance.now();
    void pool
      .query('CHECKPOINT')
      .then(() => {
        process.stderr.write(
          `[pglite-measure] checkpoint ${JSON.stringify({
            at: Date.now(),
            ms: Math.round((performance.now() - asked) * 10) / 10,
            syncs: syncCounter.calls,
            walDeferred: syncCounter.walDeferred,
            longestGapMs: syncCounter.longestGapMs,
          })}\n`
        );
      })
      .catch((error: Error) => {
        process.stderr.write(`[pglite-measure] timed CHECKPOINT failed ${error.message}\n`);
      });
  }, CHECKPOINT_EVERY_MS).unref();

  if (shape === 'pglite-space') {
    const { parseConfig, COMMUNITY_TEST_RUNTIME_ACKNOWLEDGEMENT_PHRASE } =
      await import('../../apps/server/src/services/spaces/config.ts');
    const { createSpaceServer } =
      await import('../../apps/server/src/services/spaces/startup/space-server.ts');
    const scratch = process.env.PGLITE_SPACE_SCRATCH;
    const migrationsDir = process.env.PGLITE_MIGRATIONS_DIR;
    const port = process.env.PGLITE_SPACE_PORT;
    if (!scratch || !migrationsDir || !port)
      throw new Error(
        'PGLITE_SPACE_SCRATCH, PGLITE_MIGRATIONS_DIR and PGLITE_SPACE_PORT are needed'
      );
    const webDir = join(scratch, 'web');
    mkdirSync(webDir, { recursive: true });
    writeFileSync(join(webDir, 'index.html'), '<!doctype html><title>stub</title>');
    const storage = join(scratch, 'storage');
    mkdirSync(storage, { recursive: true });
    // A small env of our own, never process.env (brief section 3).
    const env: Record<string, string> = {
      COMMUNITY_DATABASE_URL: url,
      COMMUNITY_AUTH_SECRET: 'maya-acme-auth-secret-0123456789abcdef',
      COMMUNITY_INVITE_SECRET: 'maya-acme-invite-secret-0123456789abcdef',
      COMMUNITY_BOOTSTRAP_SECRET: 'maya-acme-bootstrap-secret-0123456789abcd',
      COMMUNITY_PUBLIC_URL: `http://127.0.0.1:${port}`,
      COMMUNITY_STORAGE_PATH: storage,
      COMMUNITY_PORT: port,
      COMMUNITY_TEST_RUNTIME: 'true',
      COMMUNITY_TEST_RUNTIME_ACKNOWLEDGEMENT: COMMUNITY_TEST_RUNTIME_ACKNOWLEDGEMENT_PHRASE,
      COMMUNITY_POSTS_PER_TEN_MINUTES: '1000',
    };
    const space = createSpaceServer({
      config: parseConfig(env),
      env,
      migrationsDir,
      webDir,
      paidDecisionsArmed: false,
    });
    await space.start();
    stopSpace = () => space.stop();
  }
}

// Stop cleanly on SIGTERM before the DorkOS server's own handler exits the process.
process.prependListener('SIGTERM', () => {
  void (async () => {
    await stopSpace?.().catch(() => undefined);
    await db?.close().catch(() => undefined);
  })();
});

// The DorkOS server, as the CLI starts it: importing it runs start().
await import('../../apps/server/src/index.ts');
