/**
 * Where a shell call's relative paths are measured from (DOR-5469): the folder the call really
 * starts in (`ShellGuardRoots.start`), in place of the turn's. Split from `shell-check.ts`.
 *
 * @module services/runtimes/claude-code/shell-guard/call-folder
 */
import path from 'node:path';
import type { ShellGuardRoots } from './shell-check.js';

/** Where a write is read from when the call's folder isn't known: no real folder is named this. */
export const NO_START = '.dorkos-call-folder-not-known';

/**
 * The folders a command is read from: its own starting folder in place of the turn's. With no
 * folder to start from, a write is read from {@link NO_START}, so a relative target shows, and a
 * read is read from the turn's folder as before.
 *
 * @param roots - This launch's folders, with the call's start.
 * @param writes - Whether the reading is for writes.
 */
export function startingFolder(roots: ShellGuardRoots, writes = false): ShellGuardRoots {
  if (roots.start === null) {
    return writes ? { ...roots, cwd: path.join(path.parse(roots.cwd).root, NO_START) } : roots;
  }
  return roots.start === undefined ? roots : { ...roots, cwd: roots.start };
}
