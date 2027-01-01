/**
 * How long the macOS profile will be once Codex writes it out, checked before
 * a chat loads. Codex passes the whole profile to `sandbox-exec` as arguments.
 * Past the system's limit no command starts, and a load can wait a long time
 * before it says so. Nothing is ever dropped from the list to make it fit.
 *
 * @module services/runtimes/codex/policy/mac-profile-size
 */
import path from 'node:path';
import { realPathOf } from '@dorkos/shared/directory-grants';
import { logger } from '../../../../lib/logger.js';
import {
  MAX_PATTERN_BYTES,
  longestPatternBytes,
  patternBytes,
  plainFolderOf,
  type CodexFilesystemValue,
} from './codex-path-keys.js';
import { GLOB } from './deep-glob-scan.js';

/**
 * The most bytes a profile and the environment may take together. macOS gives
 * a command 1,048,576 bytes for both (`ARG_MAX`); the rest is room for the
 * command itself, and for what this estimate misses.
 *
 * @internal Exported for testing.
 */
export const MAX_PROFILE_BYTES = 960_000;

/** Past this many read-only paths a load gets slow; worth a line in the log. */
const SLOW_READ_ONLY_PATHS = 150;

/** Raised instead of starting Codex with a profile the system would refuse. */
export class CodexProfileTooLongError extends Error {
  /**
   * Construct with what was measured.
   *
   * @param bytes - The profile and environment, or one pattern, in bytes.
   * @param message - What to tell the person.
   */
  constructor(
    readonly bytes: number,
    message = 'Codex can’t start here. Its list of protected files is too long.'
  ) {
    super(message);
    this.name = 'CodexProfileTooLongError';
  }
}

/** The text Codex writes around each pattern or path (codex-rs 0.180, `seatbelt.rs`). */
const DENY_RULE_BYTES = 36;
const UNLINK_RULE_BYTES = 78;
/** A read-only path: two rules and a parameter to skip it for writes, one of each to keep it. */
const READ_ONLY_PATH_BYTES = 262;
/** What a hidden path adds: two rules and a parameter to skip it for reads. */
const HIDDEN_PATH_BYTES = 166;
/** A folder above an exact path: one rule and one parameter. */
const FOLDER_ABOVE_BYTES = 138;
/** `patternBytes` counts a contents ending, which a folder above a match doesn't get. */
const CONTENTS_ENDING_BYTES = patternBytes('') - '^$'.length;

/** A glob key's rules: two denies, and an unlink deny for each folder above. */
function globBytes(key: string): number {
  let bytes = 2 * (patternBytes(key) + DENY_RULE_BYTES);
  for (let at = key.lastIndexOf('/'); at >= 0; at = key.lastIndexOf('/', at - 1)) {
    bytes += patternBytes(key.slice(0, at)) - CONTENTS_ENDING_BYTES + UNLINK_RULE_BYTES;
    if (at === 0) break;
  }
  return bytes;
}

/** The same key through its folder's real path, when that differs; Codex writes both. */
function realSpelling(key: string): string | undefined {
  const folder = plainFolderOf(key);
  if (folder === '') return undefined;
  const real = realPathOf(folder);
  return real === folder ? undefined : real + key.slice(folder.length);
}

/**
 * About how many bytes of arguments Codex writes for a profile on macOS.
 *
 * @param filesystem - The profile's `filesystem` table.
 * @internal Exported for testing.
 */
export function macProfileBytes(
  filesystem: Readonly<Record<string, CodexFilesystemValue>>
): number {
  let bytes = 0;
  const above = new Set<string>();
  for (const [key, value] of Object.entries(filesystem)) {
    if (!path.isAbsolute(key)) continue;
    if (typeof value === 'string' && GLOB.test(key)) {
      const real = realSpelling(key);
      bytes += globBytes(key) + (real === undefined ? 0 : globBytes(real));
      continue;
    }
    const length = Buffer.byteLength(key);
    const access = typeof value === 'string' ? value : value['.'];
    bytes += READ_ONLY_PATH_BYTES + 2 * length;
    if (access === 'deny') bytes += HIDDEN_PATH_BYTES + length;
    for (let dir = path.dirname(key); !above.has(dir); dir = path.dirname(dir)) above.add(dir);
  }
  for (const dir of above) bytes += Buffer.byteLength(dir) + FOLDER_ABOVE_BYTES;
  return bytes;
}

/** The environment a command gets, in the same budget. */
function environmentBytes(env: Readonly<Record<string, string | undefined>>): number {
  return Object.entries(env).reduce(
    (sum, [name, value]) => sum + Buffer.byteLength(`${name}=${value ?? ''}`) + 9,
    0
  );
}

/**
 * Refuse a load whose profile macOS would refuse, before Codex starts on it.
 *
 * @param config - The load's config, with its `permissions` table.
 * @param env - The Codex process's environment.
 * @param platform - The platform the profile is for.
 * @throws {CodexProfileTooLongError} When it would not fit.
 */
export function refuseLongMacProfile(
  config: Readonly<Record<string, unknown>> | undefined,
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform = process.platform
): void {
  if (platform !== 'darwin') return;
  const profiles = (config?.permissions ?? {}) as Record<
    string,
    { filesystem?: Record<string, CodexFilesystemValue> }
  >;
  for (const { filesystem = {} } of Object.values(profiles)) {
    for (const [key, value] of Object.entries(filesystem)) {
      if (typeof value !== 'string' || !GLOB.test(key)) continue;
      const pattern = longestPatternBytes(key);
      if (pattern > MAX_PATTERN_BYTES)
        throw new CodexProfileTooLongError(
          pattern,
          'Codex can’t start here. A folder’s path is too long.'
        );
    }
    const bytes = macProfileBytes(filesystem) + environmentBytes(env);
    if (bytes > MAX_PROFILE_BYTES) throw new CodexProfileTooLongError(bytes);
    const readOnly = Object.values(filesystem).filter(
      (value) => (typeof value === 'string' ? value : value['.']) === 'read'
    ).length;
    if (readOnly > SLOW_READ_ONLY_PATHS)
      logger.warn('[CodexAppServer] many read-only paths; Codex may start slowly', {
        readOnly,
        bytes,
      });
  }
}
