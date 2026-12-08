/**
 * What a database snapshot must not keep (DOR-4001).
 *
 * Daily snapshots are kept by count (`SNAPSHOT_RETENTION`), so
 * on a computer that has been off for weeks they can outlive the 30 days the
 * turn-context record promises its text. So the text is emptied out of every
 * snapshot the moment it is written: the rows that point at it keep their
 * hashes, sizes and token counts, and a restored database reads those turns as
 * text no longer held, exactly as a record past its 30 days does.
 *
 * @module snapshot-scrub
 */
import Database from 'better-sqlite3';
import { Worker } from 'node:worker_threads';
import { sqliteDriverPath } from './backup-copies.js';

/** The table holding recorded turn text. Every other turn-context table holds only hashes and counts. */
const RECORDED_TEXT_TABLE = 'turn_context_bodies';

/**
 * Empty the recorded turn text out of a snapshot file, in place.
 *
 * Deleting with `secure_delete` on, then `VACUUM`, so the bytes are gone from
 * the file and not merely unlinked from the table. A snapshot of a database
 * that has no such table (one from before the record existed, or an
 * extension's own store) is left exactly as it is.
 *
 * @param snapshotPath - Absolute path of the snapshot just written
 * @throws When the snapshot cannot be opened or written; the caller treats that
 *   as a failed snapshot and removes the file.
 */
export function scrubSnapshot(snapshotPath: string): void {
  const copy = new Database(snapshotPath);
  try {
    const present = copy
      .prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`)
      .get(RECORDED_TEXT_TABLE);
    if (present === undefined) return;
    // Nothing to empty: leave the file as it is. This is what keeps a re-check
    // of an existing snapshot (the reuse path) cheap.
    const held = copy.prepare(`SELECT 1 FROM ${RECORDED_TEXT_TABLE} LIMIT 1`).get();
    if (held === undefined) return;
    copy.pragma('secure_delete = ON');
    copy.exec(`DELETE FROM ${RECORDED_TEXT_TABLE}`);
    copy.exec('VACUUM');
  } finally {
    copy.close();
  }
}

/**
 * {@link scrubSnapshot}'s steps, for a worker thread. CommonJS, because an eval
 * worker runs as a script; the driver path comes from the main thread so it
 * loads the same `better-sqlite3` the server already has.
 *
 * The worker is handed only the scrub's two statements, never the table's name,
 * so the turn-context privacy check can see that it stays a writer. A copy with
 * no such table fails the first one with "no such table" and is left as it is.
 * `snapshot-scrub.test.ts` runs the same cases (no table, an empty table, text
 * held) through both this and {@link scrubSnapshot}.
 */
const SCRUB_WORKER = `
const { parentPort, workerData } = require('node:worker_threads');
const Database = require(workerData.driver);
const copy = new Database(workerData.file);
try {
  let held;
  try {
    held = copy.prepare(workerData.heldSql).get();
  } catch (err) {
    if (!/no such table/.test(String(err && err.message))) throw err;
  }
  if (held !== undefined) {
    copy.pragma('secure_delete = ON');
    copy.exec(workerData.deleteSql);
    copy.exec('VACUUM');
  }
} finally {
  copy.close();
}
parentPort.postMessage('done');
`;

/**
 * {@link scrubSnapshot} in a worker thread, so the main thread keeps serving.
 *
 * Emptying the text ends in a `VACUUM`, which rewrites the whole copy in one
 * synchronous statement. On a 6.6 GB `dork.db` that held the server's only
 * thread for minutes, and the daily snapshot taken at the first start of a day
 * kept the port closed that long. The pre-migration snapshot stays on
 * {@link scrubSnapshot}: nothing may run before it finishes anyway.
 *
 * @param snapshotPath - Absolute path of the snapshot just written
 * @throws When the worker cannot load the driver, open the copy or write it.
 */
export async function scrubSnapshotOffThread(snapshotPath: string): Promise<void> {
  const driver = sqliteDriverPath();
  return new Promise<void>((resolve, reject) => {
    const worker = new Worker(SCRUB_WORKER, {
      eval: true,
      workerData: {
        driver,
        file: snapshotPath,
        heldSql: `SELECT 1 FROM ${RECORDED_TEXT_TABLE} LIMIT 1`,
        deleteSql: `DELETE FROM ${RECORDED_TEXT_TABLE}`,
      },
    });
    let done = false;
    worker.once('message', () => {
      done = true;
      resolve();
    });
    worker.once('error', reject);
    worker.once('exit', (code) => {
      if (!done) reject(new Error(`The snapshot scrub stopped early (exit code ${code})`));
    });
  });
}
