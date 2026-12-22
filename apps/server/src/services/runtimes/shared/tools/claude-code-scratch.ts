/**
 * Claude Code's own temp folder for a project (DOR-5236): `<temp>/claude-<uid>/<project>/`, where
 * the CLI keeps each session's background task output (`<session>/tasks/<task>.output`) and
 * scratch files (`<session>/scratchpad/`). `<temp>` is `CLAUDE_CODE_TMPDIR` when set, else the
 * system temp folder, and `<project>` is the working folder with every character but a letter or
 * digit turned into `-`.
 *
 * Only a task output file read there does not mark a turn (spec `fewer-asks` §8.2.1): it is the
 * output of a call the agent ran, which was judged when it ran. The shape must match exactly; any
 * other file in the folder, a scratch file among them, is anyone's words and stays a source, as
 * the rest of the temp folder does. Every spelling of a path is tested, the resolved one too, so a
 * link or a `..` out of the folder still marks, and so does a file someone else could have put
 * there or a second name for a file from elsewhere.
 *
 * @module services/runtimes/shared/tools/claude-code-scratch
 */
import { lstatSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** A Claude Code session id, the folder each session's files are kept under. */
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A background task's output file, as the CLI names it. */
const TASK_OUTPUT = /^[A-Za-z0-9_-]{1,64}\.output$/;

/**
 * Whether an absolute path is a background task's output file in this project folder, by the
 * CLI's exact shape: `<project>/<session id>/tasks/<task id>.output`, nothing deeper or beside it.
 *
 * @param absolute - The path, resolved (no `..` left in it).
 * @param projectFolder - One of {@link claudeCodeScratchFolders}.
 */
export function isClaudeCodeTaskOutput(absolute: string, projectFolder: string): boolean {
  if (!hasTaskOutputShape(absolute, projectFolder)) return false;
  // Matched only once the path resolves: a file that is not there, or is a link, stays a source,
  // and so does one whose folders lead elsewhere.
  try {
    if (!lstatSync(absolute).isFile()) return false;
    const real = realpathSync.native(absolute);
    const realProject = realpathSync.native(projectFolder);
    return hasTaskOutputShape(real, realProject) && onlyThisUserWrote(real, realProject);
  } catch {
    return false;
  }
}

/**
 * Whether only this user could have put the file there: the file and every folder from
 * `claude-<uid>` down to it belong to this user, no folder lets anyone else write in it, and the
 * file has no second name (a hard link to a file from elsewhere). In a shared temp folder anyone
 * can make `claude-<uid>` first, so the name alone proves nothing.
 *
 * @param real - The task output file, resolved.
 * @param realProject - The project folder it is below, resolved.
 */
function onlyThisUserWrote(real: string, realProject: string): boolean {
  const uid = process.getuid?.();
  if (uid === undefined) return false;
  const file = lstatSync(real);
  if (file.uid !== uid || file.nlink !== 1) return false;
  const top = path.dirname(realProject);
  for (let folder = path.dirname(real); ; folder = path.dirname(folder)) {
    const stat = lstatSync(folder);
    if (!stat.isDirectory() || stat.uid !== uid || (stat.mode & 0o022) !== 0) return false;
    if (folder === top) return true;
  }
}

/** Whether a path has the task output file's shape below a project folder, by name alone. */
function hasTaskOutputShape(absolute: string, projectFolder: string): boolean {
  const relative = path.relative(projectFolder, absolute);
  if (relative === '' || path.isAbsolute(relative)) return false;
  const parts = relative.split(path.sep);
  return (
    parts.length === 3 &&
    SESSION_ID.test(parts[0]!) &&
    parts[1] === 'tasks' &&
    TASK_OUTPUT.test(parts[2]!)
  );
}

/** How the CLI names a project's folder: the working folder, with non-alphanumerics as `-`. */
function projectSlug(cwd: string): string {
  return cwd.replace(/[^a-zA-Z0-9]/g, '-');
}

/**
 * The folders Claude Code keeps a project's sessions' own files in, in each spelling given.
 *
 * @param cwdSpellings - The working folder, as written and as the filesystem resolves it.
 * @param spell - Expands one folder into its spellings (as written and resolved).
 * @returns The project folders; none where the user id is unknown (Windows).
 */
export function claudeCodeScratchFolders(
  cwdSpellings: readonly string[],
  spell: (folder: string) => string[]
): string[] {
  const uid = process.getuid?.();
  if (uid === undefined || cwdSpellings.length === 0) return [];
  // eslint-disable-next-line no-restricted-syntax -- CLAUDE_CODE_TMPDIR is the Claude Code CLI's own variable, mirrored here, not a DorkOS setting env.ts models
  const configured = process.env.CLAUDE_CODE_TMPDIR;
  const bases = [...(configured ? [configured] : []), '/tmp', os.tmpdir()].flatMap(spell);
  const slugs = [...new Set(cwdSpellings.map(projectSlug))];
  return [...new Set(bases)].flatMap((base) =>
    slugs.map((slug) => path.join(base, `claude-${uid}`, slug))
  );
}
