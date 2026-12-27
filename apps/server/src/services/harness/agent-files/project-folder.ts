/**
 * Which folder an agent-file read or write may answer about, or why not.
 *
 * Shared by the status read (`status-read.ts`) and the two writes (`agent-file-writes.ts`),
 * because "which directory is this really, and may the caller see it" is one question and two
 * answers to it would be one of them wrong.
 *
 * `validateBoundaryOrDorkHome`, not `validateBoundary`: a DorkOS-managed agent lives at
 * `{dorkHome}/agents/<slug>`, the subtree the narrow validator refuses. That validator returns a
 * path that does not exist yet, so one `stat` after it tells an absent folder from an empty one.
 *
 * @module services/harness/agent-files/project-folder
 */
import { stat } from 'node:fs/promises';
import { BoundaryError, validateBoundaryOrDorkHome } from '../../../lib/boundary.js';
import { logger } from '../../../lib/logger.js';

/**
 * Why there is no folder to answer about: the boundary's three (`null-byte`, `outside`,
 * `not-readable`), a check that failed, a file where a folder was asked for, no folder there, and
 * a folder that would not stat.
 */
export type ProjectFolderRefusal =
  | 'null-byte'
  | 'outside'
  | 'not-readable'
  | 'check-failed'
  | 'not-a-folder'
  | 'missing'
  | 'unreadable';

/**
 * The canonical folder a call may answer about, or why not.
 *
 * @param projectPath - The absolute path the caller sent.
 * @param where - The route's name, for the log lines.
 */
export async function resolveProjectFolder(
  projectPath: string,
  where: string
): Promise<{ readonly path: string } | { readonly refusal: ProjectFolderRefusal }> {
  let resolved: string;
  try {
    resolved = await validateBoundaryOrDorkHome(projectPath);
  } catch (err: unknown) {
    if (err instanceof BoundaryError) {
      if (err.code === 'NULL_BYTE') return { refusal: 'null-byte' };
      return { refusal: err.code === 'OUTSIDE_BOUNDARY' ? 'outside' : 'not-readable' };
    }
    logger.error(`[harness] ${where} boundary check failed`, { err, projectPath });
    return { refusal: 'check-failed' };
  }
  try {
    if (!(await stat(resolved)).isDirectory()) return { refusal: 'not-a-folder' };
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return { refusal: 'missing' };
    if (code === 'EACCES') return { refusal: 'not-readable' };
    logger.error(`[harness] ${where} could not read the project directory`, {
      err,
      projectPath: resolved,
    });
    return { refusal: 'unreadable' };
  }
  return { path: resolved };
}
