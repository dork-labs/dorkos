/**
 * Where a git command writes, for a held turn (DOR-5023). A dev-linked folder is most often a git
 * working tree, and git rewrites one in many ways the path list never names (`reset --hard`,
 * `pull`, `stash pop`, …). So on a held turn every git command counts as writing its effective
 * work tree and git folder, unless its subcommand only reads: an allowlist, never a list of
 * writers. A turn that is not held never reads this.
 *
 * The work tree is worked out the way git does: each `-C` from the folder before it, then
 * `--work-tree`, `GIT_WORK_TREE=` or `-c core.worktree=`, measured from there; with none of
 * those, the folder the command starts in. `--git-dir` and `GIT_DIR=` name the git folder.
 *
 * @module services/runtimes/claude-code/shell-guard/command-writes/git-work-tree
 */
import path from 'node:path';
import type { HeldFolderKind } from '../../folder-settings/held-folder-test.js';

/** Subcommands that only read, whatever their arguments. */
const GIT_READS = new Set([
  'status',
  'log',
  'diff',
  'show',
  'rev-parse',
  'ls-files',
  'blame',
  'grep',
  'cat-file',
]);

/** The flags `git branch` and `git tag` take when they only list. */
const LIST_FLAGS: Readonly<Record<string, RegExp>> = {
  branch: /^(-l|--list|-a|--all|-r|--remotes|-v|-vv|--verbose|--show-current)$/,
  tag: /^(-l|--list)$/,
};

/** Git's own options that take the next word as their value. */
const VALUE_OPTIONS = new Set([
  '-C',
  '-c',
  '--git-dir',
  '--work-tree',
  '--namespace',
  '--super-prefix',
  '--config-env',
]);

/** `word` measured from `from`, unless it is absolute or starts at the home folder. */
function measuredFrom(from: string, word: string): string {
  return path.isAbsolute(word) || word.startsWith('~') || word.startsWith('$') || from === '.'
    ? word
    : path.join(from, word);
}

/** Whether `git branch` or `git tag` with these arguments only lists. */
function onlyLists(sub: string, rest: readonly string[]): boolean {
  const flags = LIST_FLAGS[sub];
  if (!flags) return false;
  // `git tag -l <pattern>` lists the tags that match; any other operand makes or names one.
  const listing = rest.some((arg) => /^(-l|--list)$/.test(arg));
  return rest.every((arg) => flags.test(arg) || (listing && !arg.startsWith('-')));
}

/** Variables whose value git runs as a program, or reads as config that can name one. */
const PROGRAM_VARIABLES =
  /^(GIT_PAGER|PAGER|GIT_EXTERNAL_DIFF|GIT_EDITOR|EDITOR|GIT_SSH_COMMAND|GIT_SSH|GIT_CONFIG_PARAMETERS|GIT_CONFIG_VALUE_\w+)=(.*)$/s;

/** What a held turn's git command may write, as {@link heldGitWords} reads it. */
export interface HeldGitWords {
  /** The work tree and git folder it writes, unless it only reads. */
  trees: string[];
  /** Program text git may run (config values, pager and editor variables), read as a one-liner. */
  programs: string[];
  /** Whether it names something that can't be read: a folder of git programs, or config from a variable. */
  unreadable: boolean;
}

/**
 * What a held turn's git command may write: its work tree and git folder, unless its subcommand
 * only reads, and every program text git may run on the way, whatever the work tree. Relative
 * words are measured from the folder the command starts in, which a leading `-C` already moved.
 *
 * @param before - The words before `git`: the command's variable assignments, among others.
 * @param args - The words after `git`.
 */
export function heldGitWords(before: readonly string[], args: readonly string[]): HeldGitWords {
  let from = '.';
  let workTree: string | undefined;
  let gitDir: string | undefined;
  const programs: string[] = [];
  let unreadable = false;
  for (const word of before) {
    const [, name, value] = /^(GIT_WORK_TREE|GIT_DIR|GIT_EXEC_PATH)=(.*)$/s.exec(word) ?? [];
    if (name === 'GIT_WORK_TREE') workTree = value;
    if (name === 'GIT_DIR') gitDir = value;
    if (name === 'GIT_EXEC_PATH') unreadable = true;
    const program = PROGRAM_VARIABLES.exec(word);
    if (program) programs.push(program[2]!);
  }
  let i = 0;
  for (; i < args.length; i++) {
    const arg = args[i]!;
    if (!arg.startsWith('-')) break;
    const at = arg.indexOf('=');
    const [flag, inline] = at === -1 ? [arg, undefined] : [arg.slice(0, at), arg.slice(at + 1)];
    const value = inline ?? (VALUE_OPTIONS.has(flag) ? args[++i] : undefined);
    // A leading `-C` already moved the folder the command starts in; a later one moves it on.
    if (flag === '-C' && value !== undefined && i > 1) from = measuredFrom(from, value);
    else if (flag === '--work-tree') workTree = value;
    else if (flag === '--git-dir') gitDir = value;
    else if (flag === '--config-env' || flag === '--exec-path') unreadable = true;
    else if (flag === '-c' && value !== undefined) {
      if (value.toLowerCase().startsWith('core.worktree=')) {
        workTree = value.slice('core.worktree='.length);
      } else {
        programs.push(value.slice(value.indexOf('=') + 1));
      }
    }
  }
  // A subcommand's own options that run a program: `-O<cmd>`, `--open-files-in-pager=<cmd>`,
  // and an inline `--ext-diff=` or `--textconv=`.
  for (const arg of args.slice(i + 1)) {
    const [, program] =
      /^(?:-O|--open-files-in-pager=|--ext-diff=|--textconv=)(.+)$/s.exec(arg) ?? [];
    if (program !== undefined) programs.push(program);
  }
  const sub = args[i];
  const reads = sub === undefined || GIT_READS.has(sub) || onlyLists(sub, args.slice(i + 1));
  const measured = (word: string) => measuredFrom(from, word);
  const trees = reads
    ? []
    : [measured(workTree ?? '.'), ...(gitDir !== undefined ? [measured(gitDir)] : [])];
  return { trees, programs, unreadable };
}

/**
 * The held-only folder a held turn's git command reaches ({@link heldGitWords}), `null` when it
 * can't be read, or `undefined` when it reaches none. `check` resolves one word, as a path or as
 * program text read in pieces, to the held kind it lands in, or `null` when it can't be read.
 *
 * @param words - The command's words, `git` and what comes before it included.
 * @param args - The words after `git`.
 * @param check - Resolves one word against the held folders.
 */
export function heldGitReach(
  words: readonly string[],
  args: readonly string[],
  check: (word: string, pieces: boolean) => HeldFolderKind | null | undefined
): HeldFolderKind | null | undefined {
  const git = heldGitWords(words.slice(0, words.length - args.length - 1), args);
  if (git.unreadable) return null;
  for (const [word, pieces] of [
    ...git.trees.map((word) => [word, false] as const),
    ...git.programs.map((word) => [word, true] as const),
  ]) {
    const kind = check(word, pieces);
    if (kind !== undefined) return kind;
  }
  return undefined;
}

/**
 * The files and folders a git command writes by name, on any turn: `--output` (`diff`, `log`,
 * `show`, `format-patch`, `archive`), `-o` and `--output-directory` (`format-patch`, `archive`),
 * and the file `bundle create` writes.
 *
 * @param args - The words after `git`, past a leading `-C <folder>`; a later `-C` is measured here.
 */
export function gitOutputWords(args: readonly string[]): string[] {
  let at = 0;
  // Each `-C` here comes after the first, which already moved the folder: words are measured on.
  let from = '.';
  while (at < args.length && args[at]!.startsWith('-')) {
    if (args[at] === '-C' && args[at + 1] !== undefined) from = measuredFrom(from, args[at + 1]!);
    at += VALUE_OPTIONS.has(args[at]!) ? 2 : 1;
  }
  const sub = args[at];
  const rest = args.slice(at + 1);
  const words: string[] = [];
  const short = sub === 'format-patch' || sub === 'archive';
  rest.forEach((arg, i) => {
    const inline = /^--(?:output|output-directory)=(.*)$/s.exec(arg);
    if (inline) words.push(inline[1]!);
    else if (arg === '--output' || arg === '--output-directory' || (short && arg === '-o')) {
      if (rest[i + 1] !== undefined) words.push(rest[i + 1]!);
    } else if (short && /^-o.+/s.test(arg)) words.push(arg.slice(2));
  });
  if (sub === 'bundle' && rest[0] === 'create') {
    const file = rest.slice(1).find((arg) => !arg.startsWith('-'));
    if (file !== undefined) words.push(file);
  }
  return words.map((word) => measuredFrom(from, word));
}
