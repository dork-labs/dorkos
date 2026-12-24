/**
 * What a Linux Full start requires of a rendered profile's protected paths.
 *
 * Codex on Linux holds every writable folder above each exact hidden or
 * read-only path in place for the whole command, and a path that does not
 * exist yet is held where it would be (checked on the vendored 0.180 binary:
 * each such folder is bound onto itself, so none can be renamed). A glob's
 * matches are named exactly as well (`linux-glob-matches.ts`), so their folders
 * are held too, and a mount that shows a protected path at a second place is
 * protected there too (`mount-aliases.ts`).
 *
 * What Codex can't hold, a Full start refuses rather than starting with a raw
 * error or a weaker profile:
 * - a protected path as written that passes through a link: the link could
 *   point somewhere else by the next command;
 * - a key that is not an absolute path, which nothing anchors.
 * macOS holds them itself, so this is Linux only.
 *
 * @module services/runtimes/codex/policy/full-start-hidden-paths
 */
import fs from 'node:fs';
import path from 'node:path';
import type { CodexFilesystemValue } from './codex-path-keys.js';

/** Characters that make Codex read part of a key as glob syntax. */
const GLOB_CHARS = /[*?[\]{}]/;

/**
 * Copy for a Full start that refuses because a protected path can't be held.
 *
 * @internal Exported for testing.
 */
export const FULL_HIDDEN_PATHS_COPY =
  'Codex can’t keep protected files hidden at Full access here. Choose Ask, then retry.';

/**
 * The same refusal below Full, where the agent writes only its working folders.
 *
 * @internal Exported for testing.
 */
export const HIDDEN_PATHS_COPY =
  'Codex can’t keep protected files hidden here. Choose Ask, then retry.';

/** Refuse the start; never lower the person's chosen permission level. */
export class CodexHiddenPathsUnheldError extends Error {
  /**
   * A refusal naming what can't be held.
   *
   * @param paths - The protected paths, keys or folders that can't be held.
   * @param atFull - Whether the start was at Full; the copy names that level.
   */
  constructor(
    readonly paths: readonly string[],
    readonly atFull = true
  ) {
    super(atFull ? FULL_HIDDEN_PATHS_COPY : HIDDEN_PATHS_COPY);
    this.name = 'CodexHiddenPathsUnheldError';
  }
}

/** What the check reads from the host, so a test can describe one. */
export interface FolderHost {
  /** Whether `file` is a symbolic link itself. */
  isLink(file: string): boolean;
}

/**
 * The real host.
 *
 * @internal Exported for testing.
 */
export const hostFolders: FolderHost = {
  isLink(file) {
    try {
      return fs.lstatSync(file).isSymbolicLink();
    } catch {
      return false;
    }
  },
};

/** The fixed folder a glob key searches from: the text before its first glob character. */
function globBase(key: string): string {
  const fixed = key.slice(0, key.search(GLOB_CHARS));
  return fixed.slice(0, fixed.lastIndexOf('/')) || '/';
}

/**
 * Every protected path in a Full profile that Codex can't hold: each link on
 * the way to a hidden or read-only path as written, and each key that is not
 * an absolute path. Named keys such as `:root` are Codex's own.
 *
 * @param filesystem - The rendered Full profile's `filesystem` table.
 * @param host - What the host holds; the real filesystem by default.
 * @returns The paths and keys, sorted; empty when every one can be held.
 */
export function unheldProtectedPaths(
  filesystem: Readonly<Record<string, CodexFilesystemValue | 'write'>>,
  host: FolderHost = hostFolders
): string[] {
  const unheld = new Set<string>();
  for (const [key, value] of Object.entries(filesystem)) {
    const access = typeof value === 'string' ? value : value['.'];
    if (access === 'write' || key.startsWith(':')) continue;
    if (!path.isAbsolute(key)) {
      unheld.add(key);
      continue;
    }
    const exact = typeof value !== 'string' || !GLOB_CHARS.test(key);
    const written = path.resolve(exact ? key : globBase(key));
    for (let dir = written; dir !== path.dirname(dir); dir = path.dirname(dir))
      if (host.isLink(dir)) unheld.add(dir);
  }
  return [...unheld].sort();
}
