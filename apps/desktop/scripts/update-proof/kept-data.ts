import { existsSync, readFileSync } from 'fs';
import path from 'path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { fileURLToPath } from 'url';
import { isDeepStrictEqual } from 'util';
import { readJournal } from '../smoke-data-update/journal';

/**
 * Proves an update keeps people's data.
 *
 * {@link plantData} runs once the old app has started and quit: it adds a
 * made-up channel and message, and notes what the old app wrote on its own.
 * {@link assertDataKept} runs once the new app has done the same, and looks for
 * all of it. Both need the app closed. It also wants the database brought up to
 * this build's newest change. That shows the new app opened the data only when
 * this build adds a change the old one lacks; otherwise the callers' own check
 * that the new app started is what shows it.
 *
 * It reads the database with Node's own SQLite. The `better-sqlite3` in this
 * checkout is built for Electron by the time these proofs run.
 */

/** This build's list of database changes. */
const JOURNAL = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../packages/db/drizzle/meta/_journal.json'
);

/** Tables the app fills by itself on first start: DorkBot, its author row, and #team. */
const OWN_TABLES = ['agents', 'authors', 'rooms'] as const;

/** A row this module adds, by table. `id` finds it again. */
interface PlantedRow {
  table: string;
  values: Record<string, SQLInputValue> & { id: string };
}

/** What must still be there after the update. */
export interface DataBefore {
  /** Ids of the rows the old app wrote, by table. */
  ownIds: Record<string, string[]>;
  /** The made-up rows. */
  planted: PlantedRow[];
  /** The telemetry answers in `config.json`. */
  telemetry: Record<string, unknown>;
  /** How many database changes the old app had applied. */
  migrations: number;
}

/** Open the app's database, check it is sound, and close it again after `use`. */
function withDatabase<T>(home: string, use: (db: DatabaseSync) => T): T {
  const file = path.join(home, '.dork', 'dork.db');
  // Opening a missing file would create an empty database.
  if (!existsSync(file)) throw new Error(`The app left no database at ${file}.`);
  const db = new DatabaseSync(file);
  try {
    const problems = db
      .prepare('PRAGMA integrity_check')
      .all()
      .map((row) => String(row.integrity_check));
    if (problems.join() !== 'ok') throw new Error(`${file} is damaged: ${problems.join('; ')}`);
    return use(db);
  } finally {
    db.close();
  }
}

/** Every id in a table. */
function idsIn(db: DatabaseSync, table: string): string[] {
  return db
    .prepare(`SELECT id FROM ${table}`)
    .all()
    .map((row) => String(row.id));
}

/** How many database changes have been applied, and the newest one's stamp. */
function readMigrations(db: DatabaseSync): { count: number; newest: number } {
  const row = db
    .prepare('SELECT count(*) AS count, max(created_at) AS newest FROM __drizzle_migrations')
    .get();
  return { count: Number(row?.count), newest: Number(row?.newest) };
}

/** The telemetry answers saved in the app's settings. */
function readTelemetry(home: string): Record<string, unknown> {
  const file = path.join(home, '.dork', 'config.json');
  const config = JSON.parse(readFileSync(file, 'utf-8')) as {
    telemetry?: Record<string, unknown>;
  };
  return config.telemetry ?? {};
}

/**
 * Add a made-up channel and message to the old app's data, and note what else
 * must survive.
 *
 * @param home - The home folder whose `.dork` the old app wrote. The app must be closed.
 * @returns What to look for after the update.
 * @throws If the old app left nothing to keep, since the proof would then pass on nothing.
 */
export function plantData(home: string): DataBefore {
  const telemetry = readTelemetry(home);
  if (Object.keys(telemetry).length === 0) throw new Error('The old app kept no settings.');
  return withDatabase(home, (db) => {
    const ownIds = Object.fromEntries(OWN_TABLES.map((table) => [table, idsIn(db, table)]));
    for (const [table, ids] of Object.entries(ownIds)) {
      if (ids.length === 0) throw new Error(`The old app wrote no ${table}, so nothing to keep.`);
    }
    const at = new Date().toISOString();
    // Shaped like the app's own ids: 26 characters of Crockford base32.
    const room = '01KDR00M'.padEnd(26, '0');
    const message = '01KDP0ST'.padEnd(26, '0');
    const planted: PlantedRow[] = [
      {
        table: 'rooms',
        values: {
          id: room,
          kind: 'channel',
          slug: 'lemonade-stand',
          title: 'Lemonade stand',
          topic: 'Made up for the update proof',
          created_at: at,
          last_activity_at: at,
        },
      },
      {
        table: 'room_entries',
        values: {
          id: message,
          room_id: room,
          seq: 1,
          author_id: ownIds.authors![0]!,
          kind: 'post',
          body: JSON.stringify({ text: 'We sold 42 cups today 🍋' }),
          cascade_root: message,
          created_at: at,
        },
      },
    ];
    for (const { table, values } of planted) {
      const columns = Object.keys(values);
      db.prepare(
        `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`
      ).run(...Object.values(values));
    }
    return { ownIds, planted, telemetry, migrations: readMigrations(db).count };
  });
}

/**
 * Check that everything {@link plantData} noted is still there, unchanged.
 *
 * @param home - The same home folder. The new app must have started on it and closed.
 * @param before - What {@link plantData} answered.
 * @returns One line for the log, saying what was found.
 * @throws If anything is missing or changed, or the new app never updated the
 *   database, naming all of it.
 */
export function assertDataKept(home: string, before: DataBefore): string {
  const problems: string[] = [];
  const telemetry = readTelemetry(home);
  for (const [key, value] of Object.entries(before.telemetry)) {
    if (!isDeepStrictEqual(telemetry[key], value)) {
      const [was, now] = [value, telemetry[key]].map((answer) => JSON.stringify(answer));
      problems.push(`setting telemetry.${key}: was ${was}, now ${now}`);
    }
  }
  const migrations = withDatabase(home, (db) => {
    for (const [table, ids] of Object.entries(before.ownIds)) {
      const now = new Set(idsIn(db, table));
      for (const id of ids) if (!now.has(id)) problems.push(`${table}: row ${id} is gone`);
    }
    for (const { table, values } of before.planted) {
      const columns = Object.keys(values);
      const row = db
        .prepare(`SELECT ${columns.join(', ')} FROM ${table} WHERE id = ?`)
        .get(values.id);
      if (!row) {
        problems.push(`${table}: the made-up row is gone`);
        continue;
      }
      for (const column of columns) {
        if (row[column] !== values[column]) {
          problems.push(`${table}.${column}: was ${values[column]}, now ${row[column]}`);
        }
      }
    }
    return readMigrations(db);
  });
  const { when, tag } = readJournal(JOURNAL).entries.at(-1)!;
  if (migrations.newest !== when) problems.push(`the new app never applied ${tag}`);
  if (problems.length > 0) {
    throw new Error(`The update did not keep the data:\n  ${problems.join('\n  ')}`);
  }
  const counts = Object.entries(before.ownIds).map(([table, ids]) => `${ids.length} ${table}`);
  return (
    `${counts.join(', ')}, the made-up channel and message, and the settings are all still ` +
    `there. Database changes applied: ${before.migrations} before, ${migrations.count} after.`
  );
}
