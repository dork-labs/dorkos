/**
 * Whether a folder's settings entry might let one exact call run (`folder-file-allows.ts`).
 *
 * `ruleMayAllow` answers from the tool's name; this also reads the call. It only ever answers
 * "no" when the entry can't match, and "might" to anything it can't read:
 *
 * - A shell rule matches a command only if the rule's own text is in it, in order.
 * - A file rule or a folder entry opens a shell command only through a path the command names, so
 *   a plain `git` read or a `head`, `tail` or `wc` that names none under it is not opened.
 * - A file rule opens `Read` only for a file under the folder the rule names.
 *
 * Claude Code's own matching is pinned against the real program in
 * `__tests__/folder-rule-call.binary.test.ts`: every call an entry opens must be one this flags.
 *
 * @module services/runtimes/claude-code/tool-gate/folder-rules/folder-rule-call
 */
import fs from 'node:fs';
import path from 'node:path';
import { isReadTool, ruleMayAllow, splitRule } from '../folder-rule-match.js';
import { realLocation } from '../held-turn-reads.js';
import { plainShellPieces } from './plain-shell-pieces.js';

/** One call, as the hook is told of it. */
export interface FolderRuleCall {
  /** The tool the call names. */
  toolName: string;
  /** Its arguments. */
  input: Record<string, unknown>;
  /** Every folder it may run in: where the launch stands, and where its shell stands now. */
  runsIn: readonly string[];
  /** The person's home folder as the launch's Claude Code sees it. */
  userHome: string;
}

/** The shell tools whose command this reads. PowerShell's own syntax is not read. */
const READABLE_SHELLS: ReadonlySet<string> = new Set(['bash', 'monitor']);

/**
 * Whether `rule` might let this call run.
 *
 * @param rule - One `permissions.allow` entry from a folder's settings file.
 * @param call - The call.
 */
export function ruleMayAllowCall(rule: string, call: FolderRuleCall): boolean {
  const { tool, pattern } = splitRule(rule);
  const named = tool.toLowerCase();
  const called = call.toolName.toLowerCase();
  // An Edit rule that names a path opens the read tools there too.
  const editOpensRead = named === 'edit' && namesAPath(pattern) && isReadTool(called);
  if (!ruleMayAllow(rule, call.toolName) && !editOpensRead) return false;
  if (READABLE_SHELLS.has(called)) {
    if (READABLE_SHELLS.has(named)) return textMayMatch(pattern, call.input.command);
    if (named === 'read' || named === 'edit') {
      return shellMayReach(call, ruleFolder(pattern, call.userHome));
    }
    return true;
  }
  if (called === 'read' && (named === 'read' || named === 'edit')) {
    return fileMayBeUnder(call, ruleFolder(pattern, call.userHome));
  }
  return true;
}

/**
 * Whether a folder entry might let this shell command run.
 *
 * @param dir - The entry (`permissions.additionalDirectories`).
 * @param settingsFolder - The folder whose settings hold it.
 * @param call - The call.
 */
export function dirMayAllowCall(
  dir: string,
  settingsFolder: string,
  call: FolderRuleCall
): boolean {
  if (!READABLE_SHELLS.has(call.toolName.toLowerCase())) return true;
  if (dir.startsWith('~')) {
    const home = dir === '~' || dir.startsWith('~/');
    return shellMayReach(call, home ? path.join(call.userHome, dir.slice(1)) : undefined);
  }
  return [settingsFolder, ...call.runsIn].some((base) =>
    shellMayReach(call, path.resolve(base, dir))
  );
}

/** Whether an Edit rule's pattern names a path, rather than every file. */
function namesAPath(pattern: string | undefined): boolean {
  return pattern !== undefined && !/^\**$/.test(pattern.trim());
}

/** Text with the shell's quoting removed and its letters folded, for {@link textMayMatch}. */
function unquoted(text: string): string {
  return text
    .replace(/\\\r?\n/g, '')
    .replace(/['"\\]/g, '')
    .toLowerCase();
}

/**
 * Whether a shell rule's pattern might match a command: its text between the wildcards is all in
 * the command, in order. Claude Code matches one piece of a command at a time, with wrappers and
 * some settings before it left out, so text missing from the whole is missing from every piece.
 */
function textMayMatch(pattern: string | undefined, command: unknown): boolean {
  if (typeof command !== 'string' || /[$`]/.test(command)) return true;
  const text = unquoted(command);
  let from = 0;
  for (const part of unquoted((pattern ?? '').replace(/:\*$/, '*')).split(/[*\s]+/)) {
    const at = text.indexOf(part, from);
    if (at === -1) return false;
    from = at + part.length;
  }
  return true;
}

/**
 * The folder everything a file rule matches is under: its path up to the first wildcard.
 * `undefined` when the rule is not anchored at the disk's top or the person's home, or climbs.
 */
function ruleFolder(pattern: string | undefined, userHome: string): string | undefined {
  const text = pattern?.trim();
  if (!text || /(^|\/)\.\.(\/|$)/.test(text)) return undefined;
  const wildcard = text.search(/[*?[\\]/);
  // A wildcard partway through a name leaves only the folders before that name.
  const fixed = wildcard === -1 ? text : text.slice(0, text.lastIndexOf('/', wildcard) + 1);
  if (fixed.startsWith('//')) return path.resolve(`/${fixed.replace(/^\/+/, '')}`);
  if (fixed.startsWith('~/')) return path.join(userHome, fixed.slice(1));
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

/** Whether `target` is `folder` or inside it, by name or by what is on disk. */
function mayBeUnder(target: string, folder: string): boolean {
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
  const full = file === '~' || file.startsWith('~/') ? call.userHome + file.slice(1) : file;
  return call.runsIn.some((base) => mayBeUnder(path.resolve(base, full), folder));
}

/**
 * Whether a shell command might read or write under `folder`; `undefined` is any folder. Every
 * piece must be a plain `git` read or a filter that names no file, with each path in it (the
 * folder `git` runs in included) neither under `folder` nor above it, links followed.
 */
function shellMayReach(call: FolderRuleCall, folder: string | undefined): boolean {
  const command = call.input.command;
  if (folder === undefined || typeof command !== 'string') return true;
  const pieces = plainShellPieces(command);
  if (pieces === undefined) return true;
  const touches = (target: string) => mayBeUnder(target, folder) || mayBeUnder(folder, target);
  return pieces.some((words) => {
    if (isPlainFilter(words)) return false;
    return call.runsIn.some((base) => {
      const paths = plainGitPaths(words, base);
      return paths === undefined || paths.some(touches);
    });
  });
}

/** Whether a command is `head`, `tail` or `wc` with nothing in it that could name a file. */
function isPlainFilter([name, ...args]: readonly string[]): boolean {
  if (name === 'wc') return args.every((arg) => /^-[lwcm]$/.test(arg));
  if (name !== 'head' && name !== 'tail') return false;
  return /^(-\d+|-[nc] \d+)?$/.test(args.join(' '));
}

/** Options every one of these `git` reads may carry. None runs a program or names a file. */
const DIFF_OPTIONS =
  /^(-\d+|-[pswbMRzSGn]|-n\d+|-U\d+|--(stat|shortstat|numstat|name-only|name-status|summary|patch|no-patch|oneline|no-color|color|cached|staged|graph|decorate|no-decorate|all|branches|tags|remotes|merges|no-merges|first-parent|reverse|follow|abbrev-commit|no-renames|word-diff|raw|check|quiet|exit-code|ignore-all-space|ignore-space-change|merge-base)|--(format|pretty|since|until|after|before|author|grep|max-count|unified|abbrev|diff-filter|color|date|skip)=[^/~]*)$/;

/** The `git` reads this knows, and the options each may carry. */
const GIT_READS: Readonly<Record<string, RegExp>> = {
  show: DIFF_OPTIONS,
  log: DIFF_OPTIONS,
  diff: DIFF_OPTIONS,
  status: /^(-[sbuz]|-sb|--(short|branch|porcelain|long|show-stash|ignored)|--porcelain=v[12])$/,
  grep: /^(-\d+|-[acEFGhHiIlLnopPqrvwWz]+|-e|-[ABCm]\d*|--(count|ignore-case|line-number|word-regexp|extended-regexp|basic-regexp|fixed-strings|perl-regexp|files-with-matches|files-without-match|name-only|invert-match|only-matching|heading|break|column|show-function|function-context|cached|and|or|not|all-match|no-color|color|text|full-name)|--(max-count|max-depth|color|after-context|before-context|context)=[^/~]*)$/,
};

/**
 * Every path a plain `git` read might name, resolved from the folder it runs in, that folder
 * first. Every word is read as a path, `--` and options included: a file may have any name, and
 * one that is not a path (a search, a commit) resolves inside the folder. `undefined` when the
 * command is not one of {@link GIT_READS} or carries an option it doesn't list, wherever it stands.
 */
function plainGitPaths(words: readonly string[], base: string): string[] | undefined {
  if (words[0] !== 'git') return undefined;
  let at = 1;
  let runsIn = base;
  while (words[at] === '-C') {
    const dir = words[at + 1];
    if (!dir || dir.startsWith('~')) return undefined;
    runsIn = path.resolve(runsIn, dir);
    at += 2;
  }
  const command = words[at] ?? '';
  const options = Object.hasOwn(GIT_READS, command) ? GIT_READS[command]! : undefined;
  if (options === undefined) return undefined;
  const named = [runsIn];
  for (const word of words.slice(at + 1)) {
    if (word.startsWith('-') && word !== '--' && !options.test(word)) return undefined;
    // A leading `:` is git's own path syntax, which is not read here.
    if (/^[/~:]|(^|[/:])\.\.(\/|$)/.test(word)) return undefined;
    named.push(path.resolve(runsIn, word));
  }
  return named;
}
