/**
 * The reads a held turn may make without a card (DOR-3204): a file tool reading inside the agent's
 * own folders, and a plain read-only shell command that names nothing outside them.
 *
 * Everything else a held turn calls is put to a person (`held-turn-hook.ts`), because the folder's
 * allow rules would otherwise run it unasked. These two are let through so a held turn can still
 * look around its own folder, as Default mode lets any turn: an unattended one (a beat that read a
 * stranger's words) would otherwise be refused every `ls`. Each is let through only where an allow
 * rule could not widen it: every path must resolve, symlinks followed, inside the folders, and a
 * command must be one plain command whose every option is on that command's own list. Anything
 * else asks.
 *
 * **`git status`, `log`, `diff` and `show` stay on the list.** Each can run a program a repo's
 * config names (`core.fsmonitor`, `diff.external`, a `textconv` driver). That config lives in the
 * local `.git/config` (or the user's own), which a clone or fetch never brings and a held turn
 * cannot write unasked (an edit or any other command asks). So the program it could run is one
 * somebody on this computer set up. A turn that only carries outside words on (DOR-3390) is not
 * held, so it could write that config; there every `git` command asks, and so does an edit to a
 * `.git` folder or `.gitattributes` (`carried-turn-writes.ts`). The flags that name another repo or config (`-C`, `-c`,
 * `--git-dir`, `--exec-path`) are refused by the subcommand check, and `--output` and `--ext-diff`
 * are on no list.
 *
 * **The precondition, stated (DOR-3343):** this is safe only while the repo's config names no
 * program the agent chose. An earlier turn of the same agent that was NOT held could have written
 * its own `.git/config` with file tools, and the held turn's `git status` would then run that
 * program. It runs as the agent, never as the DorkOS server, but it does get around the hold, so
 * it is a named residual until held turns check the config first. The git DorkOS runs as the
 * server goes through the audited runner (`@dorkos/shared/safe-git`) instead.
 *
 * Not checked: what a recursive search finds below a folder. The tools here do not follow a
 * symlinked folder while recursing unless told to, and the options that tell them are on no list.
 *
 * @module services/runtimes/claude-code/tool-gate/held-turn-reads
 */
import fs from 'node:fs';
import path from 'node:path';
import { expandTilde } from '../../../../lib/boundary.js';

/** File tools, and the input field each names its path in. */
const FILE_READ_PATHS: Readonly<Record<string, readonly string[]>> = {
  Read: ['file_path'],
  NotebookRead: ['notebook_path'],
  Grep: ['path'],
  Glob: ['path', 'pattern'],
  LS: ['path'],
};

/** The agent's folders, as a launch granted them. */
export interface ReadFolders {
  /** The working folder, which relative paths resolve against. */
  cwd: string;
  /**
   * Where the call's shell stands now: an earlier `cd` moves it. Absent when the caller can't know,
   * and then a file tool's relative path is not read as inside.
   */
  shellCwd?: string;
  /** Every folder a read may stay inside. */
  roots: readonly string[];
  /** The agent's home, when the turn has one: its files count wherever the turn works. */
  agentHome?: string;
}

/**
 * The folders a turn's file reads skip the card inside (DOR-3300): the working folder, the agent's
 * home (a turn in a room or a worktree still reads its own folder), this turn's grants, and the
 * skills the CLI loads for the turn, because a skill reads its own files. The deny rules still hold
 * inside all of them.
 *
 * @param turn - What this turn stands on.
 * @param turn.cwd - The working folder.
 * @param turn.agentHome - The agent's home, when the turn has one.
 * @param turn.grants - This turn's folder grants.
 * @param turn.plugins - The folders of the plugins this launch loaded.
 * @param turn.accountRoot - The launch's Claude Code account folder.
 */
export function turnReadRoots(turn: {
  cwd: string;
  agentHome?: string | null;
  grants: readonly string[];
  plugins: readonly string[];
  accountRoot: string;
}): string[] {
  return [
    turn.cwd,
    ...(turn.agentHome ? [turn.agentHome] : []),
    ...turn.grants,
    ...turn.plugins,
    path.join(turn.accountRoot, 'skills'),
  ];
}

/**
 * The folders a held turn, or work a limited key started, is judged by: reads stay inside the
 * working folder and this turn's grants.
 *
 * @param cwd - The working folder.
 * @param grants - This turn's folder grants.
 * @param agentHome - The agent's home, when the turn has one.
 */
export function heldTurnFolders(
  cwd: string,
  grants: readonly string[],
  agentHome?: string | null
): ReadFolders {
  return { cwd, roots: [cwd, ...grants], ...(agentHome ? { agentHome } : {}) };
}

/**
 * Whether a tool reads the file system at a path its input names.
 *
 * @param toolName - The tool.
 */
export function isFileReadTool(toolName: string): boolean {
  return Object.hasOwn(FILE_READ_PATHS, toolName);
}

/*
 * The options each plain read command may carry. An option belongs on a list only if it names no
 * file, runs no program, writes nothing and follows no link, in every form its pattern matches.
 */

/**
 * Options every one of these `git` reads may carry. None runs a program or names a file, so a
 * format with a `%G` part is not among them.
 */
const DIFF_OPTIONS =
  /^(-\d+|-[pswbMRzSGn]|-n\d+|-U\d+|--(stat|shortstat|numstat|name-only|name-status|summary|patch|no-patch|oneline|no-color|color|cached|staged|graph|decorate|no-decorate|all|branches|tags|remotes|merges|no-merges|first-parent|reverse|follow|abbrev-commit|no-renames|word-diff|raw|check|quiet|exit-code|ignore-all-space|ignore-space-change|merge-base)|--(format|pretty)=((?!%[-+ ]?G)[^/~])*|--(since|until|after|before|author|grep|max-count|unified|abbrev|diff-filter|color|date|skip)=[^/~]*)$/;

/** The `git` reads known here, and the options each may carry. */
const GIT_READS: Readonly<Record<string, RegExp>> = {
  show: DIFF_OPTIONS,
  log: DIFF_OPTIONS,
  diff: DIFF_OPTIONS,
  status: /^(-[sbuz]|-sb|--(short|branch|porcelain|long|show-stash|ignored)|--porcelain=v[12])$/,
};

/** The options of `head` and `tail`. */
const HEAD_OR_TAIL =
  /^(-\d+|-[nc][+-]?\d*|-[fFqvr]+|--(quiet|silent|verbose)|--(lines|bytes)=[+-]?\d+)$/;

/** The plain read commands besides `git`, and the options each may carry. */
const PLAIN_READS: Readonly<Record<string, RegExp>> = {
  ls: /^(-[aAlhrtS1dRsinogcuCx]+|--(all|almost-all|human-readable|recursive|reverse|directory|size|inode)|--color=(auto|never))$/,
  pwd: /^-[LP]$/,
  cat: /^(-[nbsAeEtTuv]+|--(number|number-nonblank|squeeze-blank|show-all|show-ends|show-tabs))$/,
  head: HEAD_OR_TAIL,
  tail: HEAD_OR_TAIL,
  wc: /^(-[lwcmL]+|--(lines|words|bytes|chars|max-line-length))$/,
  grep: /^(-\d+|-[rnivclLqsowxhHEFGPaIe]+|-[ABCm]\d*|--(recursive|line-number|ignore-case|invert-match|count|files-with-matches|files-without-match|quiet|silent|no-messages|only-matching|word-regexp|line-regexp|no-filename|with-filename|extended-regexp|fixed-strings|basic-regexp|perl-regexp|text)|--colou?r(=(auto|always|never))?|--(max-count|after-context|before-context|context)=\d+|--(include|exclude|exclude-dir)(=[^/~]*)?)$/,
  stat: /^(-[cfxlsrnt]+|-[cf]%[^/~]*|--(terse|file-system)|--(format|printf)=[^/~]*)$/,
  du: /^(-[ahcskmx]+|-d\d*|--(all|human-readable|summarize|total|apparent-size|one-file-system)|--max-depth=\d+)$/,
  find: /^-(\d+[a-zA-Z]?|name|iname|path|ipath|wholename|regex|iregex|type|size|empty|maxdepth|mindepth|depth|mtime|mmin|ctime|cmin|atime|amin|perm|user|group|xdev|mount|prune|print|print0|ls|quit|o|or|a|and|not|true|false|P|E)$/,
};

/** Shell syntax this never reads, quoted or not. */
const SHELL_SYNTAX = /[;&|<>`$(){}\\\n\r!~]/;

/** One word as the shell reads it: wrapped whole in one pair of quotes, or with nothing to expand. */
const PLAIN_WORD = /^(?:(['"])([^'"]*)\1|[^'"*?[\]#=][^'"*?[\]]*)$/;

/**
 * The words of one plain command, quotes removed, or `undefined` when any is not plain. Only a
 * space and a tab part words: the shell keeps any other white space, so a command with one is not
 * plain.
 */
function plainWords(command: string): string[] | undefined {
  if (SHELL_SYNTAX.test(command) || /[^\S \t]/.test(command)) return undefined;
  const words: string[] = [];
  for (const written of command.trim().split(/[ \t]+/)) {
    const match = PLAIN_WORD.exec(written);
    if (match === null) return undefined;
    words.push(match[2] ?? written);
  }
  return words;
}

/** Whether this computer's disks usually ignore letter case: macOS and Windows. */
const CASE_BLIND = process.platform === 'darwin' || process.platform === 'win32';

/**
 * A path folded for comparing on a disk that ignores letter case: one Unicode form (NFC), letters
 * case folded through upper case, so more spellings compare equal than the disk would open as one
 * file, never fewer. An approximation that errs toward a match. Never a compatibility fold, which
 * can turn a name into `/`, `.` or `..`. Elsewhere, the path as given.
 *
 * @param name - A path or a name.
 */
export function diskName(name: string): string {
  return CASE_BLIND ? name.normalize('NFC').toUpperCase().toLowerCase() : name;
}

/**
 * `child` measured from `parent`, both folded by {@link diskName}.
 *
 * @param parent - The folder measured from.
 * @param child - The path measured.
 */
export function relativeOnDisk(parent: string, child: string): string {
  return path.relative(diskName(parent), diskName(child));
}

/**
 * Where a path really is: the deepest part of it that exists, symlinks resolved and named as the
 * disk stores it, with the rest appended. A path that does not exist yet resolves through the
 * folders it would be in.
 *
 * @param target - An absolute path.
 */
export function realLocation(target: string): string {
  return locate(target).at;
}

/** Whether a failed lookup only means that nothing is there yet. */
function isAbsent(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

/** Whether a path is itself a link. Asked where resolving it failed, so its target is not there. */
function isLink(target: string): boolean {
  try {
    return fs.lstatSync(target).isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * {@link realLocation}, and whether it is `known`: not when a link on the way has no target, or the
 * disk refused the lookup for any reason but the path not being there.
 *
 * @param target - An absolute path.
 */
export function locate(target: string): { at: string; known: boolean } {
  let existing = target;
  let known = true;
  const rest: string[] = [];
  for (;;) {
    try {
      return { at: path.join(fs.realpathSync.native(existing), ...rest.reverse()), known };
    } catch (error) {
      if (!isAbsent(error) || isLink(existing)) known = false;
      const parent = path.dirname(existing);
      if (parent === existing) return { at: target, known };
      rest.push(path.basename(existing));
      existing = parent;
    }
  }
}

/**
 * Whether `target`, symlinks followed, is known to be one of `roots` or inside one.
 *
 * @param target - An absolute path.
 * @param roots - The folders.
 */
export function inside(target: string, roots: readonly string[]): boolean {
  const { at, known } = locate(target);
  if (!known) return false;
  return roots.some((root) => {
    const rel = path.relative(realLocation(root), at);
    return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
  });
}

/**
 * Whether a folder holds a repo's own files: what `git` looks for, each in the folder itself. Throws
 * when one is missing.
 */
function holdsRepo(gitFolder: string): boolean {
  const commonDir = path.join(gitFolder, 'commondir');
  if (fs.lstatSync(commonDir, { throwIfNoEntry: false }) !== undefined) return false;
  for (const part of ['objects', 'refs']) {
    if (!fs.lstatSync(path.join(gitFolder, part)).isDirectory()) return false;
  }
  fs.accessSync(path.join(gitFolder, 'objects'), fs.constants.X_OK);
  fs.accessSync(path.join(gitFolder, 'refs'), fs.constants.X_OK);
  const head = path.join(gitFolder, 'HEAD');
  if (!fs.lstatSync(head).isFile()) return false;
  return /^(ref: refs\/|[0-9a-f]{40})/.test(fs.readFileSync(head, 'utf8'));
}

/**
 * Whether the `.git` in `folder` makes that folder the top of its own repo: a real folder holding
 * one, or a file naming one inside `roots` or a linked worktree that names this folder back. May
 * throw when it can't be read.
 */
function isOwnRepo(folder: string, dotGit: fs.Stats, roots: readonly string[]): boolean {
  const at = path.join(folder, '.git');
  if (dotGit.isDirectory()) return holdsRepo(at);
  if (!dotGit.isFile()) return false;
  const named = /^gitdir: ([^\r\n]+)[\r\n]*$/.exec(fs.readFileSync(at, 'utf8'))?.[1];
  if (named === undefined) return false;
  const target = path.resolve(folder, named);
  if (inside(target, roots)) return true;
  const back = fs.readFileSync(path.join(target, 'gitdir'), 'utf8').replace(/[\r\n]+$/, '');
  return realLocation(path.resolve(target, back)) === realLocation(at);
}

/**
 * Whether the repo `git` would read from `base` is all inside the folders: `git` reads a repo from
 * its top, wherever in it the command stands. True where there is no repo, and false on any doubt.
 */
function repoStaysInside(base: string, roots: readonly string[]): boolean {
  try {
    for (let at = realLocation(base); ; at = path.dirname(at)) {
      const dotGit = fs.lstatSync(path.join(at, '.git'), { throwIfNoEntry: false });
      if (dotGit !== undefined) return isOwnRepo(at, dotGit, roots) && inside(at, roots);
      // A folder that is itself a repo keeps its HEAD at its own top.
      if (fs.lstatSync(path.join(at, 'HEAD'), { throwIfNoEntry: false }) !== undefined)
        return false;
      if (path.dirname(at) === at) return true;
    }
  } catch {
    return false;
  }
}

/** The folders a relative path may resolve from: the launch's, and the shell's own once it moved. */
function basesOf({ cwd, shellCwd }: ReadFolders): string[] {
  return shellCwd === undefined ? [cwd] : [cwd, shellCwd];
}

/** Whether a path as a call writes it stays inside, from every folder it may resolve from. */
function staysInside(written: string, folders: ReadFolders): boolean {
  return basesOf(folders).every((base) => inside(path.resolve(base, written), folders.roots));
}

/**
 * Whether a file tool's call reads only inside the folders. A tool this does not know, or a path it
 * cannot read, is not.
 *
 * @param toolName - The tool.
 * @param input - Its arguments.
 * @param folders - The agent's folders, and where a relative path resolves from.
 */
export function fileReadStaysInside(
  toolName: string,
  input: Record<string, unknown>,
  folders: ReadFolders
): boolean {
  const fields = FILE_READ_PATHS[toolName];
  if (fields === undefined) return false;
  return fields.every((field) => {
    // A tool given no path reads the folder it stands in.
    const value = input[field] === undefined ? '.' : input[field];
    // The CLI trims a path, so one with white space at an end is not the path it opens.
    if (typeof value !== 'string' || value !== value.trim()) return false;
    // The CLI opens `~` itself, so left as text `~/.ssh/x` would look inside the working folder.
    if (field !== 'pattern') {
      const named = expandTilde(value);
      if (folders.shellCwd === undefined && !path.isAbsolute(named)) return false;
      return staysInside(named, folders);
    }
    // A glob pattern's own wildcards cannot climb out; its literal part can, and so can a `..`
    // past a wildcard or inside braces (`{../..,x}/*`).
    if (/(^|[/{,])\.\.([/},]|$)/.test(value)) return false;
    const literal = expandTilde(value.split(/[*?[{]/)[0]!);
    if (!staysInside(literal, folders)) return false;
    // It is matched from the folder the call names, when it names one.
    const from = input.path;
    if (typeof from !== 'string' || path.isAbsolute(literal)) return true;
    return staysInside(path.join(expandTilde(from), literal), folders);
  });
}

/**
 * Whether a call is a code lookup (`LSP`) on a file inside the folders. Kept out of
 * {@link fileReadStaysInside}, whose reads a held turn makes with no card: a lookup there asks.
 *
 * @param toolName - The tool.
 * @param input - Its arguments.
 * @param folders - The agent's folders, and where a relative path resolves from.
 */
export function codeLookupStaysInside(
  toolName: string,
  input: Record<string, unknown>,
  folders: ReadFolders
): boolean {
  const file = input.filePath;
  if (toolName !== 'LSP' || typeof file !== 'string') return false;
  if (file === '' || file !== file.trim()) return false;
  const named = expandTilde(file);
  if (folders.shellCwd === undefined && !path.isAbsolute(named)) return false;
  return staysInside(named, folders);
}

/**
 * Whether a shell command is one plain read-only command that reads only inside the folders. Every
 * word is read as a path and must resolve inside them, links followed, from every folder the
 * command may run in. A word that starts with `-` must also be an option on the command's own list,
 * wherever it stands. A word that is not a path (a search, a count) resolves inside the folder. A
 * `git` command reads its whole repo, so the repo must be inside them too.
 *
 * @param command - The command line.
 * @param folders - The agent's folders, and where the command may run.
 */
export function isPlainReadCommand(command: string, folders: ReadFolders): boolean {
  const words = plainWords(command);
  if (words === undefined) return false;
  const [first = '', ...rest] = words;
  const git = first === 'git';
  const [lists, name = ''] = git ? [GIT_READS, rest[0]] : [PLAIN_READS, first];
  if (!Object.hasOwn(lists, name)) return false;
  if (git && !basesOf(folders).every((base) => repoStaysInside(base, folders.roots))) return false;
  const options = lists[name]!;
  // The folder it runs in is read too, by a command that names no other.
  return ['.', ...rest.slice(git ? 1 : 0)].every((word) => {
    if (word.startsWith('-') && word !== '--' && !options.test(word)) return false;
    // A leading `:` is git's own path syntax, and a glob after a dot matches `..` itself.
    if (word.includes('..') || word.startsWith(':') || /\.[*?[]/.test(word)) return false;
    return staysInside(word, folders);
  });
}
