/**
 * How the copy maker reads one file (spec `publish-and-share` §5.2, Security's
 * notes 2 and 3): opened once, never through a link and never blocking, the
 * descriptor checked against what the walk saw, then read and hashed in one
 * pass while the byte budget is counted.
 *
 * - The walk already refused anything that is not a regular file, from `lstat`,
 *   before this opens it: opening a pipe can hang.
 * - The open adds `O_NOFOLLOW` and `O_NONBLOCK` where the system has them, so a
 *   link swapped in is refused and a pipe swapped in does not hang.
 * - The descriptor's `fstat` must name the same device and inode the walk saw,
 *   still a regular file with one link. Anything else is left out: no swap
 *   between the check and the read.
 * - `O_NOFOLLOW` guards only the last part of the path: a folder on the way
 *   swapped for a link after the walk looked at it would lead the open out of
 *   the root. So the path's real path must be the path itself, and that path
 *   must still name the descriptor's device and inode. With one link, the file
 *   then has exactly one name, and it is inside the root. The protected list is
 *   asked again of that verified path before a byte is read.
 * - Bytes are counted as they arrive and the read stops one byte past the
 *   budget, so a file that grows while it is read cannot slip past the limit.
 *
 * @module services/publishing-copy/read-file
 */
import { createHash } from 'node:crypto';
import { constants, promises as fs, type BigIntStats } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import type { PublishCopyLeftOutReason } from './types.js';

/** Read-only, no link followed, never blocking. Flags a system lacks count as 0. */
const OPEN_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

/** How much one read asks for. */
const CHUNK_BYTES = 64 * 1024;

/** What reading one file came to. */
export type ReadOutcome =
  | { kind: 'read'; bytes: Uint8Array; sha256: string }
  | { kind: 'left_out'; reason: PublishCopyLeftOutReason }
  | { kind: 'over_budget' };

/**
 * Why an open failed, as a reason to leave the file out.
 *
 * @param err - The error the open threw.
 */
function openFailureReason(err: unknown): PublishCopyLeftOutReason {
  const code = (err as NodeJS.ErrnoException).code;
  if (code === 'ELOOP' || code === 'EMLINK') return 'symlink';
  if (code === 'EACCES' || code === 'EPERM') return 'protected';
  return 'not_regular_file';
}

/**
 * Why the opened descriptor is not the file the walk checked, or `null` when it is.
 *
 * @param checked - What `lstat` said before the open.
 * @param opened - What `fstat` says of the descriptor.
 */
function swapReason(checked: BigIntStats, opened: BigIntStats): PublishCopyLeftOutReason | null {
  if (!opened.isFile()) return 'not_regular_file';
  if (opened.nlink !== 1n) return 'hard_link';
  if (opened.dev !== checked.dev || opened.ino !== checked.ino) return 'not_regular_file';
  return null;
}

/**
 * Why the path the file was opened by is not the descriptor's one real name,
 * or `null` when it is: its real path must be the path itself (no link on the
 * way), and that path must still name the descriptor's device and inode.
 * Exported for its tests, which cannot time a swap between these two reads.
 *
 * @param absolute - The path the file was opened by.
 * @param opened - What `fstat` says of the descriptor.
 * @internal Exported for testing.
 */
export async function pathRefusal(
  absolute: string,
  opened: BigIntStats
): Promise<PublishCopyLeftOutReason | null> {
  if ((await fs.realpath(absolute)) !== absolute) return 'symlink';
  const named = await fs.lstat(absolute, { bigint: true });
  if (named.dev !== opened.dev || named.ino !== opened.ino) return 'not_regular_file';
  return null;
}

/**
 * Read a descriptor to its end, hashing as it goes, stopping as soon as more
 * than `budget` bytes have arrived.
 *
 * @param handle - The open descriptor.
 * @param budget - The most bytes this file may hold.
 */
async function readWithin(handle: FileHandle, budget: number): Promise<ReadOutcome> {
  const hash = createHash('sha256');
  const chunks: Buffer[] = [];
  let total = 0;
  for (;;) {
    // One byte past what is left is enough to know the budget is spent.
    const size = Math.min(CHUNK_BYTES, budget - total + 1);
    const buffer = Buffer.alloc(size);
    const { bytesRead } = await handle.read(buffer, 0, size, null);
    if (bytesRead === 0) break;
    total += bytesRead;
    if (total > budget) return { kind: 'over_budget' };
    const chunk = buffer.subarray(0, bytesRead);
    hash.update(chunk);
    chunks.push(chunk);
  }
  return { kind: 'read', bytes: Buffer.concat(chunks, total), sha256: hash.digest('hex') };
}

/**
 * Open, check and read one file the walk found.
 *
 * @param absolute - The file's absolute path, built on the source folder's real path.
 * @param checked - What `lstat` (bigint) said of it.
 * @param budget - The most bytes it may hold, what is left of the version's budget.
 * @param isProtected - The copy's protected-files test, asked of the verified path.
 */
export async function readCheckedFile(
  absolute: string,
  checked: BigIntStats,
  budget: number,
  isProtected: (realPath: string) => boolean
): Promise<ReadOutcome> {
  let handle: FileHandle;
  try {
    handle = await fs.open(absolute, OPEN_FLAGS);
  } catch (err) {
    return { kind: 'left_out', reason: openFailureReason(err) };
  }
  try {
    const opened = await handle.stat({ bigint: true });
    const refused =
      swapReason(checked, opened) ??
      (await pathRefusal(absolute, opened)) ??
      (isProtected(absolute) ? 'protected' : null);
    if (refused) return { kind: 'left_out', reason: refused };
    return await readWithin(handle, budget);
  } catch {
    // A read that fails part way (the disk, a file pulled away) leaves this one file out.
    return { kind: 'left_out', reason: 'not_regular_file' };
  } finally {
    await handle.close().catch(() => undefined);
  }
}
