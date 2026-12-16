/**
 * The daily snapshot keeps the server's thread free on a big database.
 *
 * Emptying recorded turn text out of a copy ends in a `VACUUM` of the whole
 * copy. On a 6.6 GB `dork.db` that one statement held the main thread for
 * minutes, and the first daily snapshot of a day kept the port closed that long.
 * The copy is made up: about 100 MB of filler turn text, big enough that the
 * inline scrub's block stands well clear of the online backup's small steps.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createDb, runMigrations, type Db } from '../index.js';
import { snapshotDaily } from '../backup.js';
import { scrubSnapshot } from '../snapshot-scrub.js';

let dir: string;
let db: Db;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'snapshot-off-thread-'));
  db = createDb(join(dir, 'dork.db'));
  runMigrations(db);
  const insert = db.$client.prepare(
    'INSERT INTO turn_context_bodies (hash, body, created_at) VALUES (?, ?, ?)'
  );
  const filler = 'Made-up turn text about a pretend launch plan. '.repeat(85);
  db.$client.transaction(() => {
    for (let i = 0; i < 25_000; i++) {
      insert.run(String(i).padStart(64, '0'), `${i} ${filler}`, '2026-11-08T00:00:00.000Z');
    }
  })();
  db.$client.pragma('wal_checkpoint(TRUNCATE)');
});

afterEach(() => {
  db.$client.close();
  rmSync(dir, { recursive: true, force: true });
});

/** How long emptying a copy of this database takes when it holds the thread. */
function onThreadScrubMs(): number {
  const copy = join(dir, 'measure.db');
  db.$client.prepare('VACUUM INTO ?').run(copy);
  const started = performance.now();
  scrubSnapshot(copy);
  return performance.now() - started;
}

/** One snapshot, timed: the longest the thread went without a 5 ms tick. */
async function snapshotGapMs(attempt: number): Promise<{ gapMs: number; written: string | null }> {
  let longestGapMs = 0;
  let last = performance.now();
  const tick = setInterval(() => {
    const now = performance.now();
    longestGapMs = Math.max(longestGapMs, now - last);
    last = now;
  }, 5);
  let written: string | null;
  try {
    written = await snapshotDaily(db, {
      dir: join(dir, `backups-${attempt}`),
      now: new Date('2026-11-08T12:00:00Z'),
    });
  } finally {
    clearInterval(tick);
  }
  // A block that ends the snapshot is seen by no tick, so count the time since the last one too.
  return { gapMs: Math.max(longestGapMs, performance.now() - last), written };
}

it('empties the copy without holding the thread for the VACUUM', async () => {
  const blockingMs = onThreadScrubMs();
  // A noisy CI neighbour can stall the thread once for reasons of its own, so
  // the best of three attempts is judged. A VACUUM back on the thread blocks
  // every attempt, so it still fails all three.
  const attempts = [];
  for (let attempt = 0; attempt < 3; attempt++) {
    const run = await snapshotGapMs(attempt);
    attempts.push(run);
    if (run.gapMs < blockingMs / 2) break;
  }
  const best = attempts.reduce((a, b) => (b.gapMs < a.gapMs ? b : a));

  const copy = new Database(best.written!, { readonly: true });
  try {
    expect(copy.prepare('SELECT count(*) AS n FROM turn_context_bodies').get()).toEqual({ n: 0 });
  } finally {
    copy.close();
  }
  // Measured against the same machine, so a slow runner moves both numbers.
  expect(best.gapMs).toBeLessThan(blockingMs / 2);
}, 120_000);
