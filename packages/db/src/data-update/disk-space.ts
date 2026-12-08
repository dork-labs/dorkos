/**
 * Room on disk for a data update, checked before anything is written.
 *
 * An update needs space twice over: the backup copy is about the size of the
 * database, and the one transaction that applies every migration grows the
 * write-ahead log by up to the size of what it rewrites, which for a table
 * rebuild is the table. Running out half way is safe (SQLite rolls the
 * transaction back) but wastes minutes and leaves the person guessing, so the
 * update refuses up front, with the number to free.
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
      `Not enough free disk space to update your data. Free up ${freeUpGb} GB and start DorkOS again.`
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
 * Refuse the update when the database's disk cannot hold it.
 *
 * Needs the database's size for the write-ahead log, the same again for the
 * backup copy unless an existing copy is reused, and {@link DISK_MARGIN_BYTES}.
 *
 * @param dbPath - The database file
 * @param options - Whether a new backup copy will be written, and a free-space reader for tests
 * @throws {NotEnoughDiskSpaceError} When the disk has less free space than that.
 */
export function assertRoomForUpdate(
  dbPath: string,
  options: { backup: boolean; readFreeSpace?: ReadFreeSpace }
): void {
  const size = sizeOf(dbPath) + sizeOf(`${dbPath}-wal`);
  const needed = (options.backup ? size : 0) + size + DISK_MARGIN_BYTES;
  const stats = (options.readFreeSpace ?? fs.statfsSync)(path.dirname(dbPath));
  const free = stats.bavail * stats.bsize;
  if (free < needed) throw new NotEnoughDiskSpaceError(Math.ceil((needed - free) / GB));
}
