/**
 * Whether two working directories are the same one. Moved out of
 * `extension-manager.ts` (Hard Rule 9).
 *
 * @module services/extensions/boot/same-cwd
 */
import path from 'node:path';

/**
 * Whether two working directories are the same one, comparing normalized
 * absolute paths so a trailing slash or a `.` segment does not read as a move.
 * Purely lexical — nothing here touches the filesystem — because this decides
 * whether to re-scan, and a directory that does not exist yet still deserves the
 * cheap answer.
 *
 * @param a - One working directory, or `null` for none.
 * @param b - The other working directory, or `null` for none.
 */
export function isSameCwd(a: string | null, b: string | null): boolean {
  if (a === null || b === null) return a === b;
  return path.resolve(a) === path.resolve(b);
}
