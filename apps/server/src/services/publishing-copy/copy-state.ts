/**
 * One copy in the making, and the checks of spec `publish-and-share` §5.2 run
 * on each file in their order: a link, not a regular file, more than one hard
 * link, protected on its real path, then the name rules, then the read and
 * the content scan. Shared by the folder walk and the path-list check.
 *
 * @module services/publishing-copy/copy-state
 */
import { promises as fs, type BigIntStats } from 'node:fs';
import path from 'node:path';
import { clampPublishingLimits } from '@dorkos/shared/config-schema';
import { holdsKeyLikeText } from './content-scan.js';
import { copyContentType, nameRefusal } from './name-rules.js';
import { protectedTestFor } from './protected-check.js';
import { readCheckedFile } from './read-file.js';
import {
  LEFT_OUT_WORDS,
  type PublishCopyFailure,
  type PublishCopyFile,
  type PublishCopyLeftOut,
  type PublishCopyLeftOutReason,
  type PublishCopyLimits,
} from './types.js';

/** A refusal for a limit the copy met. */
export type LimitFailure = Extract<PublishCopyFailure, { code: 'publish_limit' }>;

/** The one answer for a source that is missing or outside its root: the same either way. */
export const NOT_FOUND: Extract<PublishCopyFailure, { code: 'not_found' }> = Object.freeze({
  ok: false,
  code: 'not_found',
});

/** A copy in the making. */
export interface CopyState {
  /** The source folder's real path. */
  root: string;
  /** The limits, held to the service maximum. */
  limits: PublishCopyLimits;
  /** Whether an absolute real path is protected. Fails closed. */
  isProtected: (realPath: string) => boolean;
  /** Whether markdown is read as a doc's source. */
  allowMarkdown: boolean;
  /** The files kept so far. */
  files: PublishCopyFile[];
  /** The files left out so far. */
  leftOut: PublishCopyLeftOut[];
  /** The bytes kept so far. */
  totalBytes: number;
}

/**
 * Start a copy from a source folder.
 *
 * @param root - The source folder's real path.
 * @param opts - The data folder and the limits, clamped here to the service maximum.
 * @param allowMarkdown - Whether markdown is read as a doc's source.
 */
export function newCopyState(
  root: string,
  opts: { dorkHome: string; limits: PublishCopyLimits },
  allowMarkdown: boolean
): CopyState {
  return {
    root,
    limits: clampPublishingLimits(opts.limits),
    isProtected: protectedTestFor(root, opts.dorkHome),
    allowMarkdown,
    files: [],
    leftOut: [],
    totalBytes: 0,
  };
}

/**
 * The real path of a source folder, or `null` when it is missing, not a
 * folder, a link itself, or not written as a plain absolute path.
 *
 * @param root - The source folder as the caller named it.
 */
export async function realRoot(root: string): Promise<string | null> {
  if (!path.isAbsolute(root) || root.split(/[\\/]/).includes('..')) return null;
  try {
    const first = await fs.lstat(root, { bigint: true });
    if (!first.isDirectory()) return null;
    return await sameFolder(first, await fs.realpath(root));
  } catch {
    return null;
  }
}

/**
 * The real path, when it still names the folder the first `lstat` saw (same
 * device and inode), or `null`: a root swapped between the two reads is
 * refused. Exported for its tests, which cannot time that swap.
 *
 * @param first - What `lstat` (bigint) said of the root as named.
 * @param real - The root's real path.
 * @internal Exported for testing.
 */
export async function sameFolder(first: BigIntStats, real: string): Promise<string | null> {
  const now = await fs.lstat(real, { bigint: true });
  const same = now.isDirectory() && now.dev === first.dev && now.ino === first.ino;
  return same ? real : null;
}

/**
 * Name a file the copy leaves out.
 *
 * @param state - The copy.
 * @param rel - Its page-relative path.
 * @param reason - Which check left it out.
 */
export function leaveOut(state: CopyState, rel: string, reason: PublishCopyLeftOutReason): void {
  state.leftOut.push({ path: rel, reason, words: LEFT_OUT_WORDS[reason] });
}

/**
 * The refusal for a limit the copy met.
 *
 * @param limit - `version_bytes` or `version_files`.
 * @param max - That limit's value.
 */
export function limitFailure(limit: 'version_bytes' | 'version_files', max: number): LimitFailure {
  return { ok: false, code: 'publish_limit', limit, max };
}

/**
 * The checks `lstat` answers, before anything is opened.
 *
 * @param stat - What `lstat` (bigint) said.
 */
function statRefusal(stat: BigIntStats): PublishCopyLeftOutReason | null {
  if (stat.isSymbolicLink()) return 'symlink';
  if (!stat.isFile()) return 'not_regular_file';
  if (stat.nlink > 1n) return 'hard_link';
  return null;
}

/**
 * The absolute real path of a page-relative path under the copy's root.
 *
 * @param state - The copy.
 * @param rel - A page-relative path.
 */
export function absoluteOf(state: CopyState, rel: string): string {
  return path.join(state.root, ...rel.split('/'));
}

/**
 * Run every check on one entry and keep it when it passes. Only a limit stops
 * the copy; anything else leaves this one file out.
 *
 * @param state - The copy.
 * @param rel - The entry's page-relative path.
 * @param stat - What `lstat` (bigint) said of it.
 * @returns A limit refusal, or `null` to carry on.
 */
export async function copyEntry(
  state: CopyState,
  rel: string,
  stat: BigIntStats
): Promise<LimitFailure | null> {
  const absolute = absoluteOf(state, rel);
  const early =
    statRefusal(stat) ??
    (state.isProtected(absolute) ? 'protected' : nameRefusal(rel, state.allowMarkdown));
  // nameRefusal already left out a type off the list; asked again for the value.
  const contentType = copyContentType(rel, state.allowMarkdown);
  if (early || contentType === undefined) {
    leaveOut(state, rel, early ?? 'not_web_file');
    return null;
  }
  if (state.files.length >= state.limits.versionFiles) {
    return limitFailure('version_files', state.limits.versionFiles);
  }
  const budget = state.limits.versionBytes - state.totalBytes;
  const read = await readCheckedFile(absolute, stat, budget, state.isProtected);
  if (read.kind === 'over_budget') return limitFailure('version_bytes', state.limits.versionBytes);
  if (read.kind === 'left_out') {
    leaveOut(state, rel, read.reason);
    return null;
  }
  if (holdsKeyLikeText(read.bytes)) {
    leaveOut(state, rel, 'secret_content');
    return null;
  }
  state.files.push({
    path: rel,
    size: read.bytes.byteLength,
    sha256: read.sha256,
    contentType,
    bytes: read.bytes,
  });
  state.totalBytes += read.bytes.byteLength;
  return null;
}
