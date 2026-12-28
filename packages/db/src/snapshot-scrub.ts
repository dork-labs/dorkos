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
 * The setup cards' details go the same way. An approval row lives about a day
 * and its copy for much longer, so a snapshot keeps the row (who asked, what
 * was decided) and only a short line where the card's text was. That is also
 * done, once, to the copies already in the backup folder
 * ({@link clearKeptSnapshotDetails}).
 *
 * @module snapshot-scrub
 */
import Database from 'better-sqlite3';
import { Worker } from 'node:worker_threads';
import fs from 'node:fs';
import path from 'node:path';
import { sqliteDriverPath } from './backup-copies.js';
import { isSnapshotPartialBase, type SnapshotLog } from './snapshot-retention.js';

/** The table holding recorded turn text. Every other turn-context table holds only hashes and counts. */
const RECORDED_TEXT_TABLE = 'turn_context_bodies';

/**
 * The approval cards about a repo's or an agent folder's setup files, whose
 * details a snapshot does not keep.
 */
export const SETUP_CARD_CAPABILITY_IDS = [
  'runtime.apply_repo_hooks',
  'runtime.apply_repo_local_settings',
  'runtime.apply_repo_mcp',
  'runtime.apply_repo_tools',
  'runtime.apply_folder_config',
] as const;

/** What a cleared card's detail says. The migration writes the same line. */
export const CLEARED_CARD_DETAIL = 'Details removed.';

/** The rows whose detail is still to clear. */
const CARD_DETAIL_ROWS = `FROM approvals WHERE capability_id IN (${SETUP_CARD_CAPABILITY_IDS.map(
  (id) => `'${id}'`
).join(', ')}) AND detail IS NOT NULL AND detail <> '${CLEARED_CARD_DETAIL}'`;

/** Whether a copy holds a card detail to clear. */
const CARD_DETAIL_HELD = `SELECT 1 ${CARD_DETAIL_ROWS} LIMIT 1`;

/** Clear them, keeping the rows. A card still waiting ends, as the migration ends it. */
const CARD_DETAIL_CLEAR = `UPDATE approvals SET detail = '${CLEARED_CARD_DETAIL}', expires_at = CASE WHEN state = 'pending' AND consumed_at IS NULL THEN created_at ELSE expires_at END WHERE id IN (SELECT id ${CARD_DETAIL_ROWS})`;

/** SQLite's words for a copy from before the table or the column existed. */
const NOT_THERE_YET = /no such (?:table|column)/;

/**
 * Shorten the setup cards' details in an open copy. `secure_delete` does the
 * work of a `VACUUM` here, without rewriting the whole file.
 */
function clearCardDetails(copy: Database.Database): void {
  let held: unknown;
  try {
    held = copy.prepare(CARD_DETAIL_HELD).get();
  } catch (err) {
    if (!NOT_THERE_YET.test(String((err as Error).message))) throw err;
  }
  if (held === undefined) return;
  copy.pragma('secure_delete = ON');
  copy.exec(CARD_DETAIL_CLEAR);
}

/**
 * Empty the recorded turn text and the setup cards' details out of a snapshot
 * file, in place.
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
    clearCardDetails(copy);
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
 * The worker is handed only the scrub's statements, never the table's name,
 * so the turn-context privacy check can see that it stays a writer. A copy with
 * no such table fails the first one with "no such table" and is left as it is.
 * `snapshot-scrub.test.ts` runs the same cases (no table, an empty table, text
 * held) through both this and {@link scrubSnapshot}.
 */
const SCRUB_WORKER = `
const { parentPort, workerData } = require('node:worker_threads');
const Database = require(workerData.driver);
const copy = new Database(workerData.file, { fileMustExist: true });
try {
  let cards;
  try {
    cards = copy.prepare(workerData.cardsHeldSql).get();
  } catch (err) {
    if (!/no such (?:table|column)/.test(String(err && err.message))) throw err;
  }
  if (cards !== undefined) {
    copy.pragma('secure_delete = ON');
    copy.exec(workerData.cardsClearSql);
  }
  let held;
  try {
    if (workerData.heldSql) held = copy.prepare(workerData.heldSql).get();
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
  return runScrubWorker({
    file: snapshotPath,
    heldSql: `SELECT 1 FROM ${RECORDED_TEXT_TABLE} LIMIT 1`,
    deleteSql: `DELETE FROM ${RECORDED_TEXT_TABLE}`,
  });
}

/** Run {@link SCRUB_WORKER} on one copy; with no `heldSql` it clears card details only. */
function runScrubWorker(work: {
  file: string;
  heldSql?: string;
  deleteSql?: string;
}): Promise<void> {
  const driver = sqliteDriverPath();
  return new Promise<void>((resolve, reject) => {
    const worker = new Worker(SCRUB_WORKER, {
      eval: true,
      workerData: {
        driver,
        ...work,
        cardsHeldSql: CARD_DETAIL_HELD,
        cardsClearSql: CARD_DETAIL_CLEAR,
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

/** Whether a name is a finished `dork.db` copy DorkOS wrote, under either of its name shapes. */
function isDatabaseCopy(name: string): boolean {
  return name.startsWith('dork-') && isSnapshotPartialBase(name);
}

/**
 * Clear the setup cards' details in the copies already in the backup folder,
 * older `dork-` ones included. Everything else in them stays: this writes to a
 * copy only when it holds such a detail, so each is changed at most once.
 *
 * Off the main thread, one copy at a time. A copy that can't be opened or is
 * being written is left alone, and the next start tries it again. One with a
 * journal beside it is opened too, which is how SQLite finishes or undoes a
 * write that was cut short. Never rejects.
 *
 * @param dir - The backup folder
 * @param log - Where to say what happened
 */
export async function clearKeptSnapshotDetails(dir: string, log: SnapshotLog): Promise<void> {
  let names: string[];
  try {
    // Do not follow a substituted backups directory to somebody else's files.
    if (!fs.lstatSync(dir).isDirectory()) return;
    names = fs.readdirSync(dir).filter(isDatabaseCopy).sort();
  } catch {
    return;
  }
  for (const name of names) {
    const file = path.join(dir, name);
    try {
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.size === 0 || fs.existsSync(`${file}.partial`)) continue;
      await runScrubWorker({ file });
    } catch (err) {
      log.warn(`[DB] Could not tidy the backup copy ${name}`, {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
}
