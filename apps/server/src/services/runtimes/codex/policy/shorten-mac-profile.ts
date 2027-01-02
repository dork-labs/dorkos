/**
 * Write the macOS profile's rules in fewer, cheaper keys, refusing the same
 * paths. Codex passes the whole Seatbelt profile to `sandbox-exec` as one
 * argument and starts it again for every file it looks up while it loads a
 * chat, so the profile has to be short and quick to read.
 *
 * Read in codex-rs 0.180 (`sandboxing/src/seatbelt.rs`) and measured on the
 * vendored binary:
 * - A glob key costs a read and a write deny, and an unlink deny for each
 *   folder above it, repeated for every key. Keys with the same start share
 *   those when they are one key with a `{a,b}` choice ({@link foldGlobs}).
 * - An exact key costs named parameters that Seatbelt looks up one by one, so
 *   the time grows much faster than the number of keys. The same path written
 *   as a glob that matches only itself costs almost nothing. A glob may only
 *   `deny`, so a path that must stay readable keeps its exact key
 *   ({@link exactPathsAsGlobs}).
 *
 * @module services/runtimes/codex/policy/shorten-mac-profile
 */
import fs from 'node:fs';
import path from 'node:path';
import { realPathOf } from '@dorkos/shared/directory-grants';
import {
  MAX_PATTERN_BYTES,
  longestPatternBytes,
  patternBytes,
  withoutQuotes,
} from './codex-path-keys.js';
import { explicitDenyKeys } from './expand-deep-globs.js';
import { within, type Access } from './deep-glob-scan.js';

/** Where a deep glob splits into its base folder and the name it matches. */
const DEEP = '/**/';
/** A folder rule's companion key, which covers the folder's contents. */
const CONTENTS = '/**';
/** A name Codex reads as plain: alone, it covers what is inside it too. */
const PLAIN_NAME = /^(?!\.{1,2}$)[^*?[\]{}\\]+$/;
/** What can't sit inside a `{a,b}` choice: a brace, an escape, or a class with a comma. */
const UNFOLDABLE = /[{}\\]|\[[^\]]*[,/]/;

/** One key for several names after the same start. */
function joined(start: string, names: readonly string[], end: string): string {
  if (names.length === 1) return `${start}${names[0]}${end}`;
  return `${start}{${names.map((name) => name.replaceAll(',', '[,]')).join(',')}}${end}`;
}

/**
 * Fold glob keys that start the same into one key with a choice of names.
 *
 * - A plain name also covers what is inside it, but not inside braces, so its
 *   contents are named as well.
 * - Codex cuts a key at every `/` to keep the folders above a match in place,
 *   inside braces too. Names with a slash go first, where the cut text is
 *   still short; each cut names only folders above a match, or a match.
 *
 * @param keys - `deny` glob keys.
 * @internal Exported for testing.
 */
export function foldGlobs(keys: Iterable<string>): string[] {
  const folded = new Set<string>();
  const groups = new Map<string, { start: string; end: string; names: Set<string> }>();
  const add = (start: string, end: string, name: string) => {
    const id = `${start}\0${end}`;
    const group = groups.get(id) ?? { start, end, names: new Set<string>() };
    groups.set(id, group);
    group.names.add(name);
  };
  for (const key of keys) {
    const contents = key.endsWith(CONTENTS);
    const body = contents ? key.slice(0, -CONTENTS.length) : key;
    const deep = body.indexOf(DEEP);
    const at = deep >= 0 ? deep + DEEP.length : body.lastIndexOf('/') + 1;
    const start = body.slice(0, at);
    const name = body.slice(at);
    const nested = name.includes('/');
    if (name === '' || name.includes('**') || UNFOLDABLE.test(name)) {
      folded.add(key);
    } else if (contents) {
      add(start, nested ? '' : CONTENTS, nested ? name + CONTENTS : name);
    } else {
      add(start, '', name);
      if (PLAIN_NAME.test(name.slice(name.lastIndexOf('/') + 1)))
        add(start, nested ? '' : CONTENTS, nested ? name + CONTENTS : name);
    }
  }
  const depth = (name: string) => name.split('/').length;
  for (const { start, end, names } of groups.values()) {
    const growth = longestPatternBytes(start) - patternBytes(start);
    let choice: string[] = [];
    for (const name of [...names].sort((a, b) => depth(b) - depth(a) || (a < b ? -1 : 1))) {
      const longer = patternBytes(joined(start, [...choice, name], end)) + growth;
      if (choice.length > 0 && longer > MAX_PATTERN_BYTES) {
        folded.add(joined(start, choice, end));
        choice = [];
      }
      choice.push(name);
    }
    folded.add(joined(start, choice, end));
  }
  return [...folded];
}

/** What is at a path, without following a link; anything unreadable counts as there. */
function kindOf(file: string): 'missing' | 'link' | 'there' {
  try {
    return fs.lstatSync(file).isSymbolicLink() ? 'link' : 'there';
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === 'ENOENT' || code === 'ENOTDIR' ? 'missing' : 'there';
  }
}

/**
 * Whether only an exact key covers every spelling of a path: one reached
 * through a link, or with a character that stops Codex resolving the folders
 * after it.
 */
function needsLookup(key: string): boolean {
  const folder = path.posix.dirname(key);
  return /[*?[\]{}"]/.test(key) || realPathOf(folder) !== folder;
}

/**
 * Write exact keys as globs that match one path, where that refuses the same.
 *
 * A hidden path becomes a glob, except:
 * - one with a readable path inside (`~/.ssh/known_hosts`), because a glob
 *   would win over the readable one;
 * - a link, a path with nothing there yet, or one {@link needsLookup} names,
 *   which keeps its exact key beside the glob: Codex follows an exact key
 *   again for each command.
 *
 * A read-only path with nothing there yet becomes one too: there is nothing to
 * read, and it still can't be made. Not in the chat's own folders, where
 * DorkOS may make it during a turn, nor inside a hidden folder, nor where the
 * path {@link needsLookup}.
 *
 * @param entries - The rendered entries.
 * @param isGlob - Whether a key is a glob.
 * @param own - The folders the agent works in.
 */
function exactPathsAsGlobs(
  entries: Readonly<Record<string, Access>>,
  isGlob: (key: string) => boolean,
  own: readonly string[]
): Record<string, Access> {
  const exact = Object.keys(entries).filter((key) => !isGlob(key));
  const readable = exact.filter((key) => entries[key] === 'read');
  const hidden = exact.filter((key) => entries[key] === 'deny');
  const result: Record<string, Access> = { ...entries };
  for (const key of exact) {
    const kind = kindOf(key);
    if (entries[key] === 'deny') {
      if (readable.some((inner) => within(inner, key))) continue;
    } else if (
      kind !== 'missing' ||
      needsLookup(key) ||
      own.some((folder) => within(key, folder)) ||
      hidden.some((folder) => within(key, folder))
    ) {
      continue;
    }
    const globs = explicitDenyKeys(key, true);
    if (globs === undefined) continue;
    if (kind === 'there' && !needsLookup(key)) delete result[key];
    else if (entries[key] === 'read') delete result[key];
    for (const glob of globs) result[glob] = 'deny';
  }
  return result;
}

/** A shortened profile: its entries, and which of their keys are globs. */
export interface ShortenedProfile {
  /** The entries to render. */
  readonly entries: Record<string, Access>;
  /** Every glob key among them. */
  readonly globs: ReadonlySet<string>;
}

/**
 * Shorten the rendered entries for macOS.
 *
 * @param entries - The rendered entries, exact paths spelled as they are.
 * @param isGlob - Whether a key is a glob DorkOS built.
 * @param own - The folders the agent works in.
 */
export function shortenMacProfile(
  entries: Readonly<Record<string, Access>>,
  isGlob: (key: string) => boolean,
  own: readonly string[]
): ShortenedProfile {
  const exact = new Set(Object.keys(entries).filter((key) => !isGlob(key)));
  const spelled = exactPathsAsGlobs(entries, isGlob, own);
  const shortened: Record<string, Access> = {};
  const patterns: string[] = [];
  for (const [key, access] of Object.entries(spelled)) {
    if (exact.has(key)) shortened[key] = access;
    else patterns.push(...withoutQuotes(key));
  }
  const globs = new Set(foldGlobs(patterns));
  for (const key of globs) shortened[key] = 'deny';
  return { entries: shortened, globs };
}
