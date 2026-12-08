/**
 * Reuse the last pre-migration copy when the database has not changed since.
 *
 * Quitting during a data update rolls the database back to exactly where it
 * was, so the next start would copy the very same state again. Retention keeps
 * three pre-migration copies, so two or three retries would push out the copy
 * of the state before the LAST update, which is the one somebody may need. So
 * each new copy gets a small record beside it (`<copy>.source.json`) saying
 * what it was copied from, and an update whose database still matches the
 * newest copy's record counts that copy as its backup.
 *
 * **What "still matches" means.** Taken after a `wal_checkpoint(TRUNCATE)`, so
 * every committed change is in the main file and the write-ahead log is empty:
 * the file's size, modification time and identity, the header's change counter,
 * the page and free-page counts, the schema cookie, and the newest migration
 * applied. A committed change can only reach the main file through a
 * checkpoint, and a checkpoint that writes changes the modification time. An
 * update that was stopped part way committed nothing: its pages sat in the
 * write-ahead log without a commit record, which SQLite discards, and nothing
 * checkpoints an uncommitted page. Anything unexpected (a busy checkpoint, a
 * missing or different record, a copy that changed) means no reuse, which only
 * costs a fresh copy.
 *
 * @module data-update/snapshot-reuse
 */
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import type BetterSqlite3 from 'better-sqlite3';
import { PRE_MIGRATION_PATTERN } from '../backup.js';
import {
  hasWriteInProgress,
  inspectSnapshot,
  SOURCE_RECORD_SUFFIX,
} from '../snapshot-retention.js';

/** Drizzle's ledger, which every pre-migration copy carries. */
const LEDGER = '__drizzle_migrations';

/** What a database looked like when a copy was taken from it. */
export interface SourceFingerprint {
  /** `created_at` of the newest applied migration, or null for none. */
  lastApplied: number | null;
  /** Main file size, in bytes. */
  size: number;
  /** Main file modification time. */
  mtimeMs: number;
  /** Main file device. */
  dev: number;
  /** Main file inode. */
  ino: number;
  /** The header's file change counter (offset 24). */
  changeCounter: number;
  /** `PRAGMA page_count`. */
  pageCount: number;
  /** `PRAGMA freelist_count`. */
  freelistCount: number;
  /** `PRAGMA schema_version`. */
  schemaVersion: number;
}

/** The record kept beside a copy. */
interface SourceRecord {
  version: 1;
  source: SourceFingerprint;
  /** The copy as it was written, so a changed copy is never reused. */
  copy: { size: number; mtimeMs: number };
}

/** The newest migration a connection's database records, or null. */
function newestApplied(sqlite: BetterSqlite3.Database): number | null {
  const ledger = sqlite
    .prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`)
    .get(LEDGER);
  if (!ledger) return null;
  const row = sqlite
    .prepare(`SELECT created_at FROM ${LEDGER} ORDER BY created_at DESC LIMIT 1`)
    .get() as { created_at: number | null } | undefined;
  return row?.created_at == null ? null : Number(row.created_at);
}

/**
 * Checkpoint the database and read its fingerprint.
 *
 * @param sqlite - A connection to the database
 * @param dbPath - Its main file
 * @returns The fingerprint, or null when the checkpoint could not finish
 */
export function fingerprintDatabase(
  sqlite: BetterSqlite3.Database,
  dbPath: string
): SourceFingerprint | null {
  const [checkpoint] = sqlite.pragma('wal_checkpoint(TRUNCATE)') as Array<{ busy: number }>;
  if (!checkpoint || checkpoint.busy !== 0) return null;
  const stat = fs.statSync(dbPath);
  const header = Buffer.alloc(100);
  const fd = fs.openSync(dbPath, 'r');
  try {
    fs.readSync(fd, header, 0, header.length, 0);
  } finally {
    fs.closeSync(fd);
  }
  const pragma = (name: string) => Number(sqlite.pragma(name, { simple: true }));
  return {
    lastApplied: newestApplied(sqlite),
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    dev: stat.dev,
    ino: stat.ino,
    changeCounter: header.readUInt32BE(24),
    pageCount: pragma('page_count'),
    freelistCount: pragma('freelist_count'),
    schemaVersion: pragma('schema_version'),
  };
}

/**
 * Write the record beside a copy just taken. Replaces any record already there.
 *
 * @param copyPath - The pre-migration copy
 * @param source - What it was copied from
 */
export function writeSourceRecord(copyPath: string, source: SourceFingerprint): void {
  const stat = fs.statSync(copyPath);
  const record: SourceRecord = {
    version: 1,
    source,
    copy: { size: stat.size, mtimeMs: stat.mtimeMs },
  };
  const target = `${copyPath}${SOURCE_RECORD_SUFFIX}`;
  fs.writeFileSync(`${target}.tmp`, JSON.stringify(record));
  fs.renameSync(`${target}.tmp`, target);
}

/** Every field equal. */
function sameSource(a: SourceFingerprint, b: SourceFingerprint): boolean {
  return (Object.keys(b) as Array<keyof SourceFingerprint>).every((key) => a[key] === b[key]);
}

/**
 * The newest pre-migration copy, when it holds exactly this database's state.
 *
 * @param dir - The backup folder
 * @param source - The database's fingerprint now
 * @returns The copy's path, or null when it must not be reused
 */
export function findReusableSnapshot(dir: string, source: SourceFingerprint): string | null {
  let names: string[];
  try {
    names = fs.readdirSync(dir).filter((name) => PRE_MIGRATION_PATTERN.test(name));
  } catch {
    return null;
  }
  const newest = names.sort().at(-1);
  if (!newest) return null;
  const file = path.join(dir, newest);
  try {
    const record = JSON.parse(
      fs.readFileSync(`${file}${SOURCE_RECORD_SUFFIX}`, 'utf8')
    ) as SourceRecord;
    const stat = fs.lstatSync(file);
    if (
      record.version !== 1 ||
      !sameSource(record.source, source) ||
      !stat.isFile() ||
      stat.size !== record.copy.size ||
      stat.mtimeMs !== record.copy.mtimeMs ||
      hasWriteInProgress(file) ||
      inspectSnapshot(file, LEDGER) !== 'usable'
    ) {
      return null;
    }
    const copy = new Database(file, { readonly: true, fileMustExist: true, timeout: 0 });
    try {
      return newestApplied(copy) === source.lastApplied ? file : null;
    } finally {
      copy.close();
    }
  } catch {
    return null;
  }
}

/**
 * Remove records whose copy is gone, and records left half written.
 *
 * @param dir - The backup folder
 */
export function removeOrphanSourceRecords(dir: string): void {
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    const match = /^(.+\.db)\.source\.json(\.tmp)?$/.exec(name);
    if (!match || !PRE_MIGRATION_PATTERN.test(match[1])) continue;
    if (match[2] || !names.includes(match[1])) {
      fs.rmSync(path.join(dir, name), { force: true });
    }
  }
}
