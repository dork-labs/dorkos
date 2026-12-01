/** Bounded, canonical file reads for explicitly prepared Windows test artifacts. */
import { Buffer } from 'node:buffer';
import { lstat, open, realpath } from 'node:fs/promises';

/** Check that a file or directory retains its identity and version. */
export function sameEntry(first, second) {
  return (
    first.dev === second.dev &&
    first.ino === second.ino &&
    first.size === second.size &&
    first.mtimeNs === second.mtimeNs &&
    first.ctimeNs === second.ctimeNs
  );
}

/** Read a bounded regular single-link artifact after checking its canonical identity. */
export async function checkedBytes(path, limit) {
  const listed = await lstat(path, { bigint: true });
  if (!listed.isFile() || listed.nlink !== 1n || (await realpath(path)) !== path)
    throw new Error('Windows custody artifact input is not a canonical regular file');
  const file = await open(path, 'r');
  try {
    const before = await file.stat({ bigint: true });
    if (
      !before.isFile() ||
      before.nlink !== 1n ||
      !sameEntry(listed, before) ||
      before.size < 1n ||
      before.size > BigInt(limit)
    )
      throw new Error('Windows custody artifact input has an unexpected identity or size');

    const bytes = Buffer.alloc(Number(before.size) + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    const after = await file.stat({ bigint: true });
    const current = await lstat(path, { bigint: true });
    if (
      offset !== Number(before.size) ||
      !sameEntry(before, after) ||
      !sameEntry(before, current) ||
      !current.isFile() ||
      after.nlink !== 1n ||
      current.nlink !== 1n
    )
      throw new Error('Windows custody artifact input changed while reading');
    return bytes.subarray(0, offset);
  } finally {
    await file.close();
  }
}
