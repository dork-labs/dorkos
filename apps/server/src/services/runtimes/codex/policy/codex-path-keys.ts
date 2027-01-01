/**
 * How a path with glob characters is spelled in a Codex profile's
 * `filesystem` table, so a folder like `site [old]` is matched as written.
 *
 * Codex 0.163 reads a key holding `*`, `?`, `[` or `]` as a glob, and inside a
 * glob `{a,b}` is a choice. A glob key may only `deny`: a `read` one fails
 * the whole profile ("only supports `deny` access"), and a plain path that is
 * read as a glob loses its subtree. Checked on the vendored binary:
 * - inside a glob, `[c]` matches the character `c` itself, and a lone `]` is
 *   plain, on macOS (Seatbelt) and in the matcher Linux uses (`globset`);
 * - a scoped key `{ ".": access }` is always an exact path with its subtree,
 *   whatever the path holds (the `.` subpath has no glob characters);
 * - a backslash in a glob escapes the next character, so `a\b` matches `ab`.
 *   `\\` matches it on macOS, but Linux searches from the text before the
 *   first glob character as a real folder (read in codex-rs `split_glob_pattern`),
 *   and `a\\b` is no folder there; `[\\]` misses it on macOS. No spelling
 *   holds on both, so a glob over such a folder refuses instead.
 *
 * On Linux below Full, CI's bubblewrap runs (DOR-4542) read a secret file
 * through an escaped glob over `site [old]`, though the same key holds at
 * Full and on macOS at every level. A scoped key held there. So on Linux
 * below Full, a glob over a path with glob characters refuses.
 *
 * @module services/runtimes/codex/policy/codex-path-keys
 */

import { realPathOf } from '@dorkos/shared/directory-grants';
import { CodexGitMetadataPolicyError } from './git-metadata.js';

type Access = 'read' | 'deny';

/** One rendered `filesystem` value: an access, or the scoped exact-path spelling. */
export type CodexFilesystemValue = Access | { '.': Access };

/** Characters that make Codex read part of a key as glob syntax. */
const GLOB_CHARS = /[*?[\]{}]/;

/**
 * The longest pattern one key may become, in bytes. macOS refuses a pattern of
 * about 1,000 bytes ("Error reading string"), and then no command starts.
 */
export const MAX_PATTERN_BYTES = 900;

/**
 * At most how many bytes of pattern Codex writes for a key: each character as
 * the longest form it can take.
 *
 * @param key - A glob key.
 */
export function patternBytes(key: string): number {
  let bytes = Buffer.byteLength(key) + '^(/.*)?$'.length;
  for (const char of key) {
    if (char === '*') bytes += 4;
    else if (char === '?') bytes += 3;
    else if (/[.+()|[\]{}^$#&\-~\\"]/.test(char)) bytes += 1;
  }
  return bytes;
}

/**
 * The folder a key names before its first glob character, without the last `/`.
 *
 * @param key - A glob key.
 */
export function plainFolderOf(key: string): string {
  const fixed = key.slice(0, key.search(/[*?[\]{]|$/));
  return fixed.slice(0, fixed.lastIndexOf('/'));
}

/**
 * The bytes of a key's longest pattern: Codex writes its plain folder as given
 * and by its real path.
 *
 * @param key - A glob key.
 */
export function longestPatternBytes(key: string): number {
  const folder = plainFolderOf(key);
  const growth = folder === '' ? 0 : patternBytes(realPathOf(folder)) - patternBytes(folder);
  return patternBytes(key) + Math.max(0, growth);
}

/**
 * The same glob with each `"` written as `?`, which matches any one character,
 * so a folder with an unusual name works like any other.
 *
 * Codex also writes the plain folder at a key's start by its real path. When
 * that one holds a `"`, it gets a key of its own, and the key as given starts
 * with a one-character class, which leaves Codex no folder to look up.
 *
 * @param key - A glob key.
 */
export function withoutQuotes(key: string): string[] {
  const safe = key.replaceAll('"', '?');
  const folder = plainFolderOf(safe);
  const real = folder === '' ? '' : realPathOf(folder);
  if (!real.includes('"')) return [safe];
  const rest = safe.slice(folder.length);
  return [
    safe.replace(/[A-Za-z0-9._]/, '[$&]'),
    codexGlobLiteral(real).replaceAll('"', '?') + rest,
  ];
}

function refuseOnLinuxBelowFull(literal: string, linuxBelowFull: boolean): void {
  if (linuxBelowFull && GLOB_CHARS.test(literal))
    throw new CodexGitMetadataPolicyError(
      'glob-path-linux',
      new Error(`${literal} has glob characters, which Linux below Full can't match as written.`)
    );
}

/**
 * A literal path, spelled for the fixed part of a glob key: each `*`, `?`,
 * `[`, `{` and `}` becomes a one-character class. A lone `]` stays as it is:
 * `[]]` would be an empty class to Codex's Seatbelt translation.
 *
 * @param literal - A path in Codex's slash spelling, with no glob meant.
 * @param linuxBelowFull - Whether the profile is for Linux below Full.
 * @throws {CodexGitMetadataPolicyError} When the path holds a backslash, or
 *   glob characters on Linux below Full.
 */
export function codexGlobLiteral(literal: string, linuxBelowFull = false): string {
  if (literal.includes('\\'))
    throw new CodexGitMetadataPolicyError(
      'backslash-path',
      new Error(`${literal} has a backslash, which Codex reads as an escape.`)
    );
  refuseOnLinuxBelowFull(literal, linuxBelowFull);
  return literal.replace(/[*?[{}]/g, (char) => `[${char}]`);
}

/**
 * The entries with every exact path that holds a glob character moved to the
 * scoped spelling, so Codex reads it as written. Glob keys stay as they are.
 *
 * @param entries - Rendered entries, exact paths spelled as they are.
 * @param isGlob - Whether a key is a glob DorkOS built.
 */
export function codexExactKeys(
  entries: Readonly<Record<string, Access>>,
  isGlob: (key: string) => boolean = () => false
): Record<string, CodexFilesystemValue> {
  return Object.fromEntries(
    Object.entries(entries).map(([key, access]) => [
      key,
      !isGlob(key) && GLOB_CHARS.test(key) ? { '.': access } : access,
    ])
  );
}
