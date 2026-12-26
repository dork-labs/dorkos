/**
 * Settings records waiting for the server: a command that could not write to
 * the database adds its record to a small file in the data directory, and the
 * server adds those rows at its next start (`settings-record.ts`).
 *
 * Every row added from here says the command line reported it, because the
 * server did not see the command run.
 *
 * ## Each record is added once
 *
 * The file is renamed before it is read, so a command running at the same
 * moment starts a new one. A record's id is its Activity line's id, and one
 * already in the database is skipped, so a start that stopped halfway can be
 * repeated.
 *
 * ## A file that cannot be read never blocks the next one
 *
 * It is renamed and kept, with a warning. A file whose rows the database
 * refused is a different case: it stays where it is for the next start.
 *
 * @module lib/command-line/pending-settings-records
 */
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeSync,
} from 'node:fs';
import path from 'node:path';
import type { Db } from '@dorkos/db';
import { ulid } from 'ulidx';
import { logger, logError } from '../logger.js';
import type { AccountIds } from '../../services/record/audit/account-ids.js';
import {
  SettingsRecordSchema,
  writeSettingsRecord,
  type SettingsRecord,
} from './settings-record.js';

/** The file, under the data directory, where records wait: one JSON object per line. */
const PENDING_SETTINGS_RECORDS_FILE = 'pending-settings-records.jsonl';

/** What the file is renamed to while its records are added. */
const IMPORTING_FILE = 'pending-settings-records.importing.jsonl';

/** The most the file may hold: thousands of records, and still quick to add at a start. */
const MAX_FILE_BYTES = 1_000_000;

/**
 * How the file is opened: to add at its end, never through a link, and without
 * waiting. Windows has neither of the last two flags.
 */
const APPEND_FLAGS =
  constants.O_WRONLY |
  constants.O_APPEND |
  constants.O_CREAT |
  (constants.O_NOFOLLOW ?? 0) |
  (constants.O_NONBLOCK ?? 0);

/**
 * Add one record to the pending file.
 *
 * @param dorkHome - The resolved data directory.
 * @param record - The record.
 * @throws {Error} When the file cannot be written, is not a regular file, or is full.
 */
export function savePendingSettingsRecord(dorkHome: string, record: SettingsRecord): void {
  const line = Buffer.from(`${JSON.stringify(record)}\n`, 'utf8');
  const fd = openSync(path.join(dorkHome, PENDING_SETTINGS_RECORDS_FILE), APPEND_FLAGS, 0o600);
  try {
    const file = fstatSync(fd);
    if (!file.isFile()) throw new Error('the pending settings records are not a regular file');
    if (file.size + line.length > MAX_FILE_BYTES) {
      throw new Error('the pending settings records file is full');
    }
    writeSync(fd, line);
  } finally {
    closeSync(fd);
  }
}

/** One line as a record, or `undefined` when it is not one. */
function parseLine(line: string): SettingsRecord | undefined {
  try {
    return SettingsRecordSchema.safeParse(JSON.parse(line)).data;
  } catch {
    return undefined;
  }
}

/**
 * Add every record waiting in the pending file to the database, then remove
 * the file. Called once at startup. Never throws: a line that is not a record
 * is skipped with a warning, a file that cannot be read is renamed and kept,
 * and a file whose rows could not be written is kept for the next start.
 *
 * @param dorkHome - The resolved data directory.
 * @param db - The database.
 * @param accounts - The account-id resolver.
 */
export function addPendingSettingsRecords(
  dorkHome: string,
  db: Db,
  accounts: Pick<AccountIds, 'forAgentIdentity'>
): void {
  const pending = path.join(dorkHome, PENDING_SETTINGS_RECORDS_FILE);
  const importing = path.join(dorkHome, IMPORTING_FILE);
  try {
    // What an earlier start left first: the rename below would replace it.
    addFrom(importing, db, accounts);
    if (!lstatSync(pending, { throwIfNoEntry: false })) return;
    renameSync(pending, importing);
    addFrom(importing, db, accounts);
  } catch (err) {
    logger.warn(
      '[Config] could not add the settings records the command line saved; the next start tries again',
      logError(err)
    );
  }
}

/** The file's text, or `undefined` once a file that cannot be read has been renamed. */
function readOrSetAside(file: string): string | undefined {
  try {
    const found = lstatSync(file);
    if (!found.isFile()) throw new Error('not a regular file');
    if (found.size > MAX_FILE_BYTES) throw new Error('too large');
    return readFileSync(file, 'utf8');
  } catch (err) {
    const kept = `${file}.unreadable-${ulid()}`;
    renameSync(file, kept);
    logger.warn('[Config] could not read the settings records the command line saved', {
      kept,
      ...logError(err),
    });
    return undefined;
  }
}

/** Add one file's records, then remove it. Throws when the database refuses one. */
function addFrom(file: string, db: Db, accounts: Pick<AccountIds, 'forAgentIdentity'>): void {
  if (!lstatSync(file, { throwIfNoEntry: false })) return;
  const text = readOrSetAside(file);
  if (text === undefined) return;
  let skipped = 0;
  const now = new Date().toISOString();
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    const record = parseLine(line);
    if (!record) {
      skipped += 1;
      continue;
    }
    // A clock that ran ahead must not date a row after the start that added it.
    writeSettingsRecord(db, accounts, { ...record, at: record.at < now ? record.at : now }, true);
  }
  rmSync(file, { force: true });
  if (skipped > 0) {
    logger.warn('[Config] skipped saved settings records that could not be read', { skipped });
  }
}
