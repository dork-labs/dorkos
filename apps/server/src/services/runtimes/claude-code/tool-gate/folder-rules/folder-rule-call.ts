/**
 * Whether an allow rule might let one exact call run, for the folder check (`folder-file-allows.ts`)
 * and a limited key's level (`key-level/rules-in-force.ts`).
 *
 * `ruleMayAllow` answers from the tool's name. This adds the rules whose reach depends on the
 * call: an `Edit` rule that names a path counts for the read tools too, and for `Read` only when
 * the file may be under the folder the rule names. Anything it can't read counts.
 *
 * @module services/runtimes/claude-code/tool-gate/folder-rules/folder-rule-call
 */
import fs from 'node:fs';
import path from 'node:path';
import { isReadTool, ruleMayAllow, splitRule } from '../folder-rule-match.js';
import { locate, realLocation } from '../held-turn-reads.js';

/** One call, as the hook is told of it. */
export interface FolderRuleCall {
  /** The tool the call names. */
  toolName: string;
  /** Its arguments. */
  input: Record<string, unknown>;
  /** Every folder it may run in: where the launch stands, and where its shell stands now. */
  runsIn: readonly string[];
  /**
   * The person's home folder as the launch's Claude Code sees it. Left out, a `~` could be anywhere.
   */
  userHome?: string;
}

/**
 * Whether `rule` might let this call run.
 *
 * @param rule - One `permissions.allow` entry.
 * @param call - The call.
 */
export function ruleMayAllowCall(rule: string, call: FolderRuleCall): boolean {
  if (ruleMayAllow(rule, call.toolName)) return true;
  const { tool, pattern } = splitRule(rule);
  if (tool.toLowerCase() !== 'edit' || !namesAPath(pattern)) return false;
  if (!isReadTool(call.toolName)) return false;
  if (call.toolName.toLowerCase() !== 'read') return true;
  return fileMayBeUnder(call, ruleFolder(pattern, call.userHome));
}

/** Whether an Edit rule's pattern names a path, rather than every file. */
function namesAPath(pattern: string | undefined): boolean {
  return pattern !== undefined && !/^\**$/.test(pattern.trim());
}

/**
 * The folder everything a file rule matches is under: its path up to the first wildcard.
 * `undefined` when the rule is not anchored at the disk's top or the person's home, climbs, holds a
 * line break, or names a Windows drive.
 */
function ruleFolder(pattern: string | undefined, userHome?: string): string | undefined {
  const text = pattern?.trim();
  if (!text || /(^|\/)\.\.(\/|$)|[\r\n]/.test(text)) return undefined;
  if (process.platform === 'win32' && text.startsWith('//')) return undefined;
  const wildcard = text.search(/[*?[\\]/);
  // A wildcard partway through a name leaves only the folders before that name.
  const fixed = wildcard === -1 ? text : text.slice(0, text.lastIndexOf('/', wildcard) + 1);
  if (fixed.startsWith('//')) return path.resolve(`/${fixed.replace(/^\/+/, '')}`);
  if (fixed.startsWith('~/') && userHome) return path.join(userHome, fixed.slice(1));
  return undefined;
}

/** The second name macOS gives every path on its data disk. */
const DATA_DISK = /^\/system\/volumes\/data(?=\/|$)/;

/**
 * A path folded for comparing. Claude Code ignores letter case in these rules on every system, so
 * this does too, unlike `diskName`.
 */
const folded = (target: string): string =>
  target.normalize('NFC').toUpperCase().toLowerCase().replace(DATA_DISK, '') || '/';

/** A path as given and by real path. */
const spellings = (target: string): string[] => [target, realLocation(target)].map(folded);

/** Whether `target` is `folder` or inside it, both folded. */
function isUnder(target: string, folder: string): boolean {
  const rel = path.relative(folder, target);
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

/** What a path is on disk, whatever it is called; `undefined` when nothing is there. */
function diskId(target: string): string | undefined {
  const stat = fs.statSync(target, { throwIfNoEntry: false });
  return stat && `${stat.dev}:${stat.ino}`;
}

/**
 * Whether `target` is `folder` or inside it, by name or by what is on disk. Also true when where
 * either one really is can't be told.
 */
function mayBeUnder(target: string, folder: string): boolean {
  if (!locate(target).known || !locate(folder).known) return true;
  const folders = spellings(folder);
  if (spellings(target).some((one) => folders.some((dir) => isUnder(one, dir)))) return true;
  const wanted = diskId(folder);
  if (wanted === undefined) return false;
  for (let at = realLocation(target); ; at = path.dirname(at)) {
    if (diskId(at) === wanted) return true;
    if (path.dirname(at) === at) return false;
  }
}

/** Whether the file a `Read` call names might be under `folder`; `undefined` is any folder. */
function fileMayBeUnder(call: FolderRuleCall, folder: string | undefined): boolean {
  const named = call.input.file_path;
  if (folder === undefined || typeof named !== 'string') return true;
  const file = named.trim();
  if (/(^|\/)\.\.(\/|$)/.test(file)) return true;
  const atHome = file === '~' || file.startsWith('~/');
  if (atHome && !call.userHome) return true;
  const full = atHome ? call.userHome + file.slice(1) : file;
  return call.runsIn.some((base) => mayBeUnder(path.resolve(base, full), folder));
}
