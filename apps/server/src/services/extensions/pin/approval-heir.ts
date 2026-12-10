/**
 * Where an approval goes when the copy it names is uninstalled: to another
 * copy of the same trusted origin with the same files, which the person's
 * decision covers too (spec `flow-multiproject` §9.1). A copy with other files
 * (another version) was never approved, so it inherits nothing (DOR-4895).
 *
 * @module services/extensions/pin/approval-heir
 */
import { realpathSync } from 'fs';
import path from 'path';
import type { ExtensionRecord } from '@dorkos/extension-api';
import type { ExtensionApprovedSource } from '@dorkos/shared/config-schema';

/**
 * Whether `target` is `root` or lies inside it, compared lexically.
 *
 * @param target - Path to test.
 * @param root - Directory that may contain it.
 */
export function isPathWithin(target: string, root: string): boolean {
  const rel = path.relative(path.resolve(root), path.resolve(target));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * The copy outside `installRoot` that inherits the approval for `id` when the
 * package at `installRoot` is removed, if any.
 *
 * @param id - The extension id.
 * @param recorded - Its stored approval.
 * @param installRoot - The package being removed.
 * @param copies - Every copy the last scan found, shadowed ones too.
 */
export function approvalHeirOf(
  id: string,
  recorded: ExtensionApprovedSource | undefined,
  installRoot: string | undefined,
  copies: Iterable<ExtensionRecord>
): ExtensionRecord | undefined {
  if (!installRoot || !recorded?.origin || !isPathWithin(recorded.path, installRoot)) {
    return undefined;
  }
  return [...copies].find(
    (rec) =>
      rec.id === id &&
      // Never matches a copy whose files, or the yes's, are unread.
      rec.currentDigest === (recorded.digest ?? null) &&
      !isPathWithin(rec.path, installRoot) &&
      rec.trustedOrigin?.plugin === recorded.origin?.plugin &&
      rec.trustedOrigin?.source === recorded.origin?.source
  );
}

/**
 * A path with every symlink resolved, so two spellings of one folder compare
 * equal. A path that is gone (a package mid-removal) resolves its nearest
 * existing parent and keeps the rest as written.
 *
 * @param target - Path to resolve.
 */
function realPath(target: string): string {
  const resolved = path.resolve(target);
  try {
    return realpathSync.native(resolved);
  } catch {
    const parent = path.dirname(resolved);
    if (parent === resolved) return resolved;
    return path.join(realPath(parent), path.basename(resolved));
  }
}

/**
 * {@link isPathWithin}, after resolving symlinks on both sides: a project
 * reached through a symlink is the same folder as its real path.
 *
 * @param target - Path to test.
 * @param root - Directory that may contain it.
 */
export function isRealPathWithin(target: string, root: string): boolean {
  return isPathWithin(realPath(target), realPath(root));
}

/**
 * Whether removing the package at `installRoot` must leave `id`'s approval,
 * permissions, tool settings and server alone, because they are about a copy
 * outside it: the copy the stored approval names (DOR-2383), or, when no
 * approval names a copy, the copy that runs (DOR-3539). Paths compare with
 * symlinks resolved, so a project reached through a link is still the folder
 * being removed.
 *
 * @param recorded - The stored approval for the id, if any.
 * @param live - The copy of the id that runs now, if any.
 * @param installRoot - The package being removed.
 * @returns A sentence for the log when it is kept, else undefined.
 */
export function keptForAnotherCopy(
  recorded: ExtensionApprovedSource | undefined,
  live: ExtensionRecord | undefined,
  installRoot: string | undefined
): string | undefined {
  if (!installRoot) return undefined;
  if (recorded) {
    return isRealPathWithin(recorded.path, installRoot)
      ? undefined
      : `its approval is for the copy at ${recorded.path}`;
  }
  return live && !isRealPathWithin(live.path, installRoot)
    ? `the copy that runs is at ${live.path}`
    : undefined;
}
