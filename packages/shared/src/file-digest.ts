/**
 * The one per-file SHA-256 primitive (DOR-2197): a file's bytes, streamed, as
 * bare hex. Both sides hash files through it, so there is one definition of a
 * file's digest: the install record (`marketplace/lib/records/tree-scan.ts`)
 * and the package content hash (`workspace/package-hash.ts`).
 *
 * @module shared/file-digest
 */
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';

/**
 * A file's SHA-256, streamed, as 64 lowercase hex characters.
 *
 * @param absPath - The file to hash.
 * @returns 64 lowercase hex characters.
 */
export async function fileSha256Hex(absPath: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(absPath)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}
