/** OpenCode's file permissions, checked before grants and automatic approval. */
import path from 'node:path';
import { isSameOrInside } from '@dorkos/shared/directory-grants';
import { ceilingIsByKey } from '@dorkos/shared/permission-semantics';
import type { ApprovalEvent } from '@dorkos/shared/types';
import {
  canonical,
  isProtectedPath,
  searchTouchesProtectedPath,
  type ProtectedPathRoots,
} from '../../../core/protected-paths/protected-path-check.js';
import type { ApprovalRouting } from './approvals.js';
import { nativeReadDenied } from './session-rules.js';

/** A read or edit permission's concrete paths; malformed file asks fail closed. */
export function protectedFileVerdict(
  approval: Pick<ApprovalEvent, 'toolName' | 'input'>,
  roots: ProtectedPathRoots
): 'deny' | 'allow' | undefined {
  const search = ['grep', 'glob'].includes(approval.toolName);
  const read = approval.toolName === 'read';
  const write = approval.toolName === 'edit';
  if (!read && !write && !search) return undefined;
  let details: Record<string, unknown>;
  try {
    details = JSON.parse(approval.input);
  } catch {
    return 'deny';
  }
  if (!details || typeof details !== 'object' || Array.isArray(details)) return 'deny';
  if (search) {
    // Set from the correlated native tool input by mapPermissionAsked. Without
    // a concrete root, never assume the pattern means the working directory.
    const root = details.dorkosSearchRoot;
    if (typeof root !== 'string' || !root || !path.isAbsolute(roots.cwd)) return 'deny';
    // A link followed by a parent segment can name a different folder when
    // the sidecar normalizes the path before resolving links.
    try {
      if (canonical(root, roots.cwd) !== canonical(path.resolve(roots.cwd, root), roots.cwd))
        return 'deny';
    } catch {
      return 'deny';
    }
    return searchTouchesProtectedPath(root, roots, nativeReadDenied) ? 'deny' : 'allow';
  }

  const paths = askedPaths(details);
  if (paths === null || paths.length === 0) return 'deny';
  const denied = paths.some(
    (file) =>
      isProtectedPath(file, write ? 'write' : 'read', roots) ||
      (write && isProtectedPath(file, 'read', roots))
  );
  return denied ? 'deny' : read ? 'allow' : undefined;
}

/**
 * The concrete paths a read or edit ask names, from the ask's parsed input; `null` when a file
 * entry is malformed, so the caller refuses it. Edit may name worktree-relative paths.
 *
 * @param details - The ask's parsed input.
 */
export function askedPaths(details: Record<string, unknown>): string[] | null {
  const paths: string[] = [];
  for (const key of ['filepath', 'filePath', 'path']) {
    if (typeof details[key] === 'string') paths.push(details[key]);
  }
  if (Array.isArray(details.files)) {
    for (const file of details.files) {
      if (!file || typeof file !== 'object') return null;
      for (const key of ['filePath', 'movePath']) {
        if (typeof file[key] === 'string') paths.push(file[key]);
      }
    }
  }
  // Reads carry a single concrete path in patterns. Edit may carry worktree-relative paths.
  if (paths.length === 0 && Array.isArray(details.patterns)) {
    for (const item of details.patterns) {
      if (typeof item === 'string' && !/[?*]/.test(item)) paths.push(item);
    }
  }
  return paths;
}

/**
 * Whether an `edit` ask goes to a person though the turn's mode would approve it. In work a key
 * below Full autonomy started (`TurnPermissionLevel.byKey`), an edit is approved on its own only
 * when every file it names really sits in the chat's folder or in a folder the turn may write.
 * Each path is read as the disk resolves it, links first and `..` after; one that can't be read
 * goes to a person. Always `false` outside a key's work, and for any other ask.
 *
 * @param turn - The turn's folder, its write grants and the ceiling it was sent with.
 * @param approval - The mapped ask.
 */
export function editNeedsPerson(
  turn: Pick<ApprovalRouting, 'cwd' | 'directory' | 'grants' | 'permissionCeiling'>,
  approval: Pick<ApprovalEvent, 'toolName' | 'input'>
): boolean {
  if (approval.toolName !== 'edit' || !ceilingIsByKey(turn.permissionCeiling)) return false;
  const base = turn.directory || turn.cwd;
  try {
    const files = askedPaths(JSON.parse(approval.input) as Record<string, unknown>);
    if (files === null || files.length === 0) return true;
    const writable = (turn.grants ?? []).filter((grant) => grant.access === 'write');
    const folders = [base, ...writable.map((grant) => grant.path)].map((folder) =>
      canonical(folder, base)
    );
    return files.some((file) => {
      const real = canonical(file, base);
      return !folders.some((folder) => isSameOrInside(real, folder));
    });
  } catch {
    return true;
  }
}
