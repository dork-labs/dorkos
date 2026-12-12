/**
 * Room on disk for a data update, checked before anything is written.
 *
 * The one transaction that applies every migration grows the write-ahead log by
 * up to the size of what it rewrites, which for a table rebuild is the table.
 * Running out half way is safe (SQLite rolls the transaction back) but wastes
 * minutes and leaves the person guessing, so the migrations refuse up front,
 * with the number to free. Checked after the backup copy is written: that copy
 * is taken exactly as before (`snapshotBeforeMigrations` in `backup.ts`), and
 * says so itself when it has no room.
 *
 * @module data-update/disk-space
 */
import fs from 'node:fs';
import path from 'node:path';

/** Kept free beyond what the update itself needs, so the computer is not left full. */
export const DISK_MARGIN_BYTES = 1_000_000_000;

/** Bytes in the GB the message counts in: the decimal one the Finder shows. */
const GB = 1_000_000_000;

/** Thrown when the disk holding the database has too little room for the update. */
export class NotEnoughDiskSpaceError extends Error {
  /** Whole GB to free, rounded up. */
  readonly freeUpGb: number;

  /**
   * Build the message the person sees: how much to free, and what then.
   *
   * @param freeUpGb - Whole GB the person has to free, rounded up
   */
  constructor(freeUpGb: number) {
    super(
      `Not enough free disk space to update your data. Free up ${freeUpGb} GB, then try again.`
    );
    this.name = 'NotEnoughDiskSpaceError';
    this.freeUpGb = freeUpGb;
  }
}

/** The part of `fs.statfsSync` this reads; a test passes its own. */
export type ReadFreeSpace = (dir: string) => { bavail: number; bsize: number };

/** Size of a file, or 0 when it is not there. */
function sizeOf(file: string): number {
  try {
    return fs.statSync(file).size;
  } catch {
    return 0;
  }
}

/**
 * Refuse the migrations when the database's disk cannot hold them.
 *
 * Needs the database's size for the write-ahead log, and {@link DISK_MARGIN_BYTES}.
 *
 * @param dbPath - The database file
 * @param options - A free-space reader, for tests
 * @throws {NotEnoughDiskSpaceError} When the disk has less free space than that.
 */
export function assertRoomForUpdate(
  dbPath: string,
  options: { readFreeSpace?: ReadFreeSpace } = {}
): void {
  const size = sizeOf(dbPath) + sizeOf(`${dbPath}-wal`);
  const needed = size + DISK_MARGIN_BYTES;
  const stats = (options.readFreeSpace ?? fs.statfsSync)(path.dirname(dbPath));
  const free = stats.bavail * stats.bsize;
  if (free < needed) throw new NotEnoughDiskSpaceError(Math.ceil((needed - free) / GB));
}
