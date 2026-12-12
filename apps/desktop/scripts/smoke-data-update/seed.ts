import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  statfsSync,
  writeFileSync,
} from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { parseArgs } from 'util';
import { createDb, migrationsFolder, runMigrations } from '@dorkos/db';

/**
 * Seed a data folder shaped like an older release's, full of made-up data, for
 * the "Updating your data" timing proof (`run.ts`, DOR-5688).
 *
 * The database gets exactly the migrations the base release shipped (read from
 * that release's own journal, `--base-journal`), through the same runner the
 * server uses, so its migration ledger is the one a real install of that
 * release has. Then made-up recorded turn text fills it to `--mb`: the table
 * the backup's scrub empties (`snapshot-scrub.ts`), so the backup does all
 * three of its costly parts — the copy, the delete and the vacuum — on it.
 *
 * Runs before the native rebuild in `desktop-smoke.yml`: it loads
 * `better-sqlite3` under plain Node, and the rebuild flips it to Electron's ABI.
 *
 * ```bash
 * tsx scripts/smoke-data-update/seed.ts --base-journal <file> --home <dir> --mb 3072
 * ```
 *
 * Writes `<home>/.dork/dork.db` and `<home>.seed.json` (the pending migration
 * tags, for the timing proof to check the backup's file name against).
 */

/** One row of made-up turn text. Big rows land in overflow pages, as real turn text does. */
const ROW_BYTES = 256 * 1024;

/** Rows per transaction. */
const BATCH_ROWS = 256;

/** Room the backup needs beside the database: its copy and the scrub's rollback journal. */
const DISK_FACTOR = 3;

/** Headroom left for the rest of the job (the packaged app, logs, the next steps). */
const DISK_SPARE_BYTES = 5 * 1024 ** 3;

/** One entry of a Drizzle migration journal. */
interface JournalEntry {
  /** Journal position. */
  idx: number;
  /** When the migration was generated; the ledger's `created_at`. */
  when: number;
  /** The migration's name, its `.sql` file without the extension. */
  tag: string;
}

/** A Drizzle migration journal (`meta/_journal.json`). */
interface Journal {
  /** Every migration, in order. */
  entries: JournalEntry[];
}

/** Read a journal file. */
function readJournal(file: string): Journal {
  return JSON.parse(readFileSync(file, 'utf-8')) as Journal;
}

/**
 * The migrations the base release shipped, as the head's journal lists them.
 *
 * Migrations are append-only, so the base's list must be the start of the
 * head's. When the head adds none, the newest one is left pending instead, so
 * there is always a real update to run.
 *
 * @param head - The head's journal.
 * @param base - The base release's journal.
 * @returns The entries to apply, and whether the fallback was taken.
 * @throws If the base is not the start of the head.
 */
export function baseEntries(
  head: Journal,
  base: Journal
): { applied: JournalEntry[]; fallback: boolean } {
  const baseTags = base.entries.map((entry) => entry.tag);
  const headTags = head.entries.slice(0, baseTags.length).map((entry) => entry.tag);
  const mismatch = baseTags.findIndex((tag, i) => headTags[i] !== tag);
  if (mismatch !== -1) {
    throw new Error(
      `The base release's migration ${mismatch + 1} (${baseTags[mismatch]}) is not the head's ` +
        `(${headTags[mismatch] ?? 'none'}). Shipped migrations are append-only; one was changed.`
    );
  }
  const applied = head.entries.slice(0, baseTags.length);
  if (applied.length < head.entries.length) return { applied, fallback: false };
  return { applied: applied.slice(0, -1), fallback: true };
}

/** Made-up turn text, `bytes` long, starting with `id` so no two rows are the same. */
function madeUpText(id: number, filler: string, bytes: number): string {
  const head = `Made-up turn ${id} for the desktop data update smoke. `;
  return (head + filler).slice(0, bytes);
}

/** Seed the folder. */
function main(): void {
  const { values } = parseArgs({
    options: {
      'base-journal': { type: 'string' },
      home: { type: 'string' },
      mb: { type: 'string', default: '3072' },
    },
  });
  const baseJournal = values['base-journal'];
  const home = values.home;
  const mb = Number(values.mb);
  if (!baseJournal || !home || !Number.isFinite(mb) || mb <= 0) {
    throw new Error('Usage: smoke-data-update/seed.ts --base-journal <file> --home <dir> --mb <n>');
  }
  const seedBytes = mb * 1024 ** 2;

  const dorkHome = path.join(home, '.dork');
  mkdirSync(dorkHome, { recursive: true });
  const disk = statfsSync(dorkHome);
  const free = disk.bavail * disk.bsize;
  const needed = seedBytes * (1 + DISK_FACTOR) + DISK_SPARE_BYTES;
  console.log(
    `Free disk: ${(free / 1024 ** 3).toFixed(1)} GB; this run needs about ${(needed / 1024 ** 3).toFixed(1)} GB.`
  );
  if (free < needed) {
    throw new Error(`Not enough free disk for a ${mb} MB seed; lower DATA_UPDATE_SEED_MB.`);
  }

  const shipped = migrationsFolder();
  const head = readJournal(path.join(shipped, 'meta', '_journal.json'));
  const { applied, fallback } = baseEntries(head, readJournal(baseJournal));
  const pending = head.entries.slice(applied.length).map((entry) => entry.tag);
  if (fallback) {
    console.log(
      'The head adds no migration since the base release; leaving its newest one pending.'
    );
  }

  // The runner applies whatever the folder's journal lists, so a copy whose
  // journal ends at the base release migrates exactly as that release did.
  const folder = mkdtempSync(path.join(os.tmpdir(), 'dorkos-base-migrations-'));
  cpSync(shipped, folder, { recursive: true });
  writeFileSync(
    path.join(folder, 'meta', '_journal.json'),
    JSON.stringify({ ...head, entries: applied }, null, 2)
  );

  const dbPath = path.join(dorkHome, 'dork.db');
  const startedAt = Date.now();
  const db = createDb(dbPath);
  try {
    runMigrations(db, folder);
    const insert = db.$client.prepare(
      'INSERT INTO turn_context_bodies (hash, body, created_at) VALUES (?, ?, ?)'
    );
    const filler = 'Lorem ipsum made-up words for a smoke run, nobody said this. '.repeat(
      Math.ceil(ROW_BYTES / 60)
    );
    const rows = Math.ceil(seedBytes / ROW_BYTES);
    const createdAt = new Date().toISOString();
    const batch = db.$client.transaction((from: number, to: number) => {
      for (let id = from; id < to; id++) {
        insert.run(
          `smoke-${id.toString(16).padStart(8, '0')}`,
          madeUpText(id, filler, ROW_BYTES),
          createdAt
        );
      }
    });
    for (let from = 0; from < rows; from += BATCH_ROWS)
      batch(from, Math.min(rows, from + BATCH_ROWS));
    db.$client.pragma('wal_checkpoint(TRUNCATE)');
  } finally {
    db.$client.close();
    rmSync(folder, { recursive: true, force: true });
  }

  const size = statSync(dbPath).size;
  writeFileSync(`${home}.seed.json`, JSON.stringify({ pending, bytes: size }, null, 2));
  console.log(
    `Seeded ${dbPath}: ${applied.length} of ${head.entries.length} migrations applied, ` +
      `${(size / 1024 ** 3).toFixed(2)} GB, in ${((Date.now() - startedAt) / 1000).toFixed(1)} s. ` +
      `Pending: ${pending.join(', ')}`
  );
}

if (
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main();
}
