/**
 * What a tool call may write, by its name and input: nothing, the files it names, or any file.
 *
 * A file tool names what it changes. A shell command, a helper or another server's tool may write
 * anything. An input that cannot be read, or has not all arrived, may too.
 *
 * @module services/record/agent-files/tool-writes
 */
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { expandTilde } from '../../../lib/boundary.js';
import { operationOf } from '../audit/tool-call-row.js';

/** What a call may write: the absolute paths it names, or `any`. An empty list is nothing. */
export type ToolWrites = readonly string[] | 'any';

/** Tools that write one file, and name it in one of {@link PATH_FIELDS}. */
const FILE_TOOLS: ReadonlySet<string> = new Set(['edit', 'write', 'multiedit', 'notebookedit']);
const PATH_FIELDS = ['file_path', 'filePath', 'path', 'notebook_path'];
/** Tools that write each file of a patch. */
const PATCH_TOOLS: ReadonlySet<string> = new Set(['applypatch', 'apply_patch', 'patch']);
/** Tools that write no file, some of which wait hours for a person. */
const WRITE_NOTHING: ReadonlySet<string> = new Set([
  'askuserquestion',
  'question',
  'enterplanmode',
  'exitplanmode',
  'todowrite',
  'toolsearch',
]);

/** The file names a patch's text or change list holds. */
function patchFiles(fields: Record<string, unknown>): string[] {
  if (Array.isArray(fields.changes)) {
    return fields.changes.flatMap((change: { path?: unknown; kind?: { move_path?: unknown } }) =>
      [change?.path, change?.kind?.move_path].filter((at) => typeof at === 'string')
    );
  }
  const text = Object.values(fields).filter((value) => typeof value === 'string');
  return [
    ...text.join('\n').matchAll(/^\*\*\* (?:(?:Update|Add|Delete) File|Move to): (.+)$/gm),
  ].map((found) => found[1]!.trim());
}

/**
 * What a call may write.
 *
 * @param name - The tool's name as its runtime reported it.
 * @param input - Its input as it arrived, whole or in part.
 * @param cwd - The turn's working folder, when known.
 */
export function toolWrites(name: string, input: string, cwd: string | undefined): ToolWrites {
  const lower = name.toLowerCase();
  if (operationOf(name) === 'access' || WRITE_NOTHING.has(lower)) return [];
  const isPatch = PATCH_TOOLS.has(lower);
  if (!isPatch && !FILE_TOOLS.has(lower)) return 'any';
  let fields: Record<string, unknown>;
  try {
    fields = JSON.parse(input) as Record<string, unknown>;
  } catch {
    return 'any';
  }
  const named = isPatch
    ? patchFiles(fields ?? {})
    : PATH_FIELDS.map((field) => fields?.[field]).filter((at) => typeof at === 'string');
  const paths = named.map((at) => expandTilde(at));
  if (paths.length === 0 || (!cwd && !paths.every((at) => path.isAbsolute(at)))) return 'any';
  return paths.map((at) => path.resolve(cwd ?? path.sep, at));
}

/** A path as the file system names it, or as spelled when it is not there. */
function real(at: string): string {
  try {
    return realpathSync.native(at);
  } catch {
    return at;
  }
}

/**
 * Whether the paths a call names include a file, by any link to it.
 *
 * @param writes - What the call may write.
 * @param file - The file's own path.
 */
export function namesFile(writes: ToolWrites, file: string): boolean {
  return writes !== 'any' && writes.some((at) => at === file || real(at) === real(file));
}
