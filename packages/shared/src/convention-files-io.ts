/**
 * Filesystem operations for convention files (SOUL.md, NOPE.md, MEMORY.md).
 *
 * Node.js-only — uses `node:path` and `node:fs/promises`. Writes go through
 * `./atomic-write.js`, so this module and the memory engine serialise against
 * each other on the same file rather than racing.
 * For browser-safe constants and pure helpers, use `@dorkos/shared/convention-files`.
 *
 * @module shared/convention-files-io
 */
import { join } from 'node:path';
import { lstat } from 'node:fs/promises';
import { withFileLock } from './atomic-write.js';
import { readFileThroughSwap } from './file-swap.js';
import type { ConventionFileName } from './convention-files.js';
import { MANIFEST_DIR } from './manifest.js';

/**
 * Read a convention file from disk. Returns null if not found.
 *
 * "Not found" drops an agent's boundaries from a turn, or blanks its editor, so
 * a save landing on Windows must not read as it: see `./file-swap.js`.
 *
 * @param projectPath - Absolute path to the agent's project directory
 * @param filename - Convention file name, from `CONVENTION_FILES`
 */
export async function readConventionFile(
  projectPath: string,
  filename: ConventionFileName
): Promise<string | null> {
  try {
    const filePath = join(projectPath, MANIFEST_DIR, filename);
    return await readFileThroughSwap(filePath);
  } catch {
    return null;
  }
}

/**
 * Write a convention file to disk, atomically and serialised against every
 * other writer of the same file in this process.
 *
 * **This used to be a bare `fs.writeFile`, and against `MEMORY.md` that
 * destroyed data.** The memory engine does a read-modify-write under
 * {@link withFileLock}; this writer held no lock and truncated in place, so the
 * two interleaved on one file with no mutual exclusion. `fs.writeFile` opens
 * with `O_TRUNC`, which means there is a real window in which the file is
 * ZERO BYTES on disk — and if the engine's read landed in that window it saw an
 * empty memory, appended one note to nothing, and committed the truncation as a
 * successful save. Measured before this fix: ~3.5% of interleaves (7 of 200)
 * lost every note in the file, silently, reporting `{ saved: true }`.
 *
 * Routing through `withFileLock` fixes both halves at once. The lock gives
 * mutual exclusion with the engine — same path, same key, so the editor and
 * `memory_write` queue behind each other instead of overlapping — and the
 * writer it hands back publishes through a unique temp file and an atomic
 * rename, so no reader ever observes a partial or empty file.
 *
 * `SOUL.md` and `NOPE.md` inherit the same guarantee. They were never
 * read-modify-written concurrently, so they were not losing data, but they were
 * equally capable of being read half-written by a turn assembling its prompt.
 *
 * Safe to call from anywhere: no caller of this function runs inside a
 * `withFileLock` critical section (checked across the monorepo), so the
 * non-reentrancy guard cannot fire here.
 *
 * @param projectPath - Absolute path to the agent's project directory
 * @param filename - Convention file name, from `CONVENTION_FILES`
 * @param content - File content to write
 */
export async function writeConventionFile(
  projectPath: string,
  filename: ConventionFileName,
  content: string
): Promise<void> {
  const filePath = join(projectPath, MANIFEST_DIR, filename);
  await withFileLock(filePath, (write) => write(content));
}

/**
 * Write a convention file only when none exists yet, under the same per-path
 * lock as {@link writeConventionFile}.
 *
 * A marketplace agent's persona and memory belong to the agent, not to the
 * package that shipped it (ADR 260923-163516): an install may seed a missing
 * `SOUL.md`, `NOPE.md` or `MEMORY.md`, but must never replace one, because an
 * update or reinstall runs the same scaffold over files the agent already has.
 * Any existing entry counts, an empty file included: emptying a memory is a
 * choice, not an absence.
 *
 * The existence check and the write happen inside one {@link withFileLock}
 * critical section, so two writers in this process never both write. A second
 * process creating the file in that window is the cross-process residual
 * `./atomic-write.js` documents for every writer here.
 *
 * @param projectPath - Absolute path to the agent's project directory
 * @param filename - Convention file name, from `CONVENTION_FILES`
 * @param content - File content to write when the file is absent
 * @returns `true` when this call wrote the file, `false` when one was already there
 */
export async function writeConventionFileIfAbsent(
  projectPath: string,
  filename: ConventionFileName,
  content: string
): Promise<boolean> {
  const filePath = join(projectPath, MANIFEST_DIR, filename);
  return withFileLock(filePath, async (write) => {
    try {
      await lstat(filePath);
      return false;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
    await write(content);
    return true;
  });
}
