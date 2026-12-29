/**
 * Whether a local tool call reads a given file: what decides that a turn read an agent's file that
 * carries a mark, and so takes the mark (`record/agent-files`).
 *
 * - A file read or edit reads its file, by any path, link or hard link to it.
 * - A search reads it when it starts at or above the file and its pattern could match a line of it.
 * - A shell command is read by the check for outside files (`shell-outside-text.ts`): it reads the
 *   file when it names it, its folder or a glob that reaches it, or searches or copies a tree the
 *   file is in.
 * - A listing (`ls`, `find`, a glob tool) reads names, not words.
 *
 * An input that cannot be read counts as a read.
 *
 * @module services/runtimes/shared/tools/marked-file-reads
 */
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { localCallKind, localReadTargetsOf } from './outside-text-tools.js';
import { commandOf } from '../../claude-code/shell-guard/shell-command.js';
import type { OutsideFileTests, SearchWalk } from './outside-file-places.js';
import { commandReachesPlace, shellCommandOf } from './shell-outside-text.js';

/** One tool call, as its runtime reported it. */
export interface LocalCall {
  runtime: string;
  toolName: string;
  /** An object, or its JSON text. */
  input: unknown;
  cwd?: string | undefined;
}

/** A path as the file system names it, or as spelled when it is not there. */
function real(at: string): string {
  try {
    return realpathSync(at);
  } catch {
    return path.resolve(at);
  }
}

/** Whether two paths are one file, a hard link included. */
function sameFile(a: string, b: string): boolean {
  if (real(a) === real(b)) return true;
  try {
    const [one, two] = [statSync(a), statSync(b)];
    return one.dev === two.dev && one.ino === two.ino;
  } catch {
    return false;
  }
}

/** Whether a file is at or below a folder (or is that path itself). */
function reaches(root: string, file: string): boolean {
  const from = real(root);
  const to = real(file);
  return to === from || to.startsWith(from.endsWith(path.sep) ? from : `${from}${path.sep}`);
}

/** A call's input as an object, or `undefined` when it is not one. */
function fieldsOf(input: unknown): Record<string, unknown> | undefined {
  try {
    const value: unknown = typeof input === 'string' ? JSON.parse(input) : input;
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** Whether a search from above the file could show a line of it, by its file filter and pattern. */
function searchCouldMatch(input: unknown, file: string): boolean {
  const fields = fieldsOf(input) ?? {};
  const only = fields.glob ?? fields.include;
  // A filter that names files and leaves this one out; one that excludes counts as a match.
  if (typeof only === 'string' && /^[^!,\s{}]+$/.test(only)) {
    const matched = path.matchesGlob(path.basename(file), only) || path.matchesGlob(file, only);
    if (!matched && !only.includes('/')) return false;
  }
  // Plain words, or a choice of them, are looked for in any case. Any other pattern may match.
  const pattern = fields.pattern ?? fields.query;
  if (typeof pattern !== 'string' || !/^[\w\s'"/:,@#-]+(?:\|[\w\s'"/:,@#-]+)*$/.test(pattern)) {
    return true;
  }
  try {
    const text = readFileSync(file, 'utf8').toLowerCase();
    return pattern.split('|').some((choice) => text.includes(choice.toLowerCase()));
  } catch {
    return true;
  }
}

/** Commands that show, make or remove names and never a file's words. */
const NAMES_ONLY: ReadonlySet<string> = new Set([
  ...[
    'ls',
    'cd',
    'pushd',
    'popd',
    'pwd',
    'stat',
    'du',
    'tree',
    'find',
    'fd',
    'fdfind',
    'test',
    '[',
  ],
  ...['mkdir', 'touch', 'rm', 'rmdir', 'basename', 'dirname', 'realpath', 'readlink'],
]);
/** What makes one of them run a command on the names, or open a file: `find -exec`, `$(<file)`. */
const RUNS_MORE = /^(?:-exec|-execdir|-ok|-okdir|-x|-X|--exec|--exec-batch)$|[$`<]/;

/** Commands that copy or print a whole tree. */
const COPIES_A_TREE: ReadonlySet<string> = new Set([
  ...['cp', 'mv', 'tar', 'zip', 'rsync', 'ditto', 'cpio', 'pax'],
]);
/** Git commands that print or copy the files git tracks. */
const GIT_PRINTS: ReadonlySet<string> = new Set([
  ...['diff', 'show', 'grep', 'blame', 'archive', 'stash', 'log'],
]);

/** Whether git tracks the file, by its name in the index of a folder above it. */
function tracked(file: string): boolean {
  const dorkFolder = path.dirname(file);
  const home = path.dirname(dorkFolder);
  try {
    const name = path.join(path.basename(dorkFolder), path.basename(file));
    return readFileSync(path.join(home, '.git', 'index')).includes(name);
  } catch {
    // Not a checkout's own root: a linked one keeps its index elsewhere.
    return existsSync(path.join(home, '.git'));
  }
}

/** The tests the shell check puts a command's paths to, for one file. */
function testsFor(file: string): OutsideFileTests {
  const folder = path.dirname(file);
  const name = path.basename(file).toLowerCase();
  const holdsPath = (at: string): boolean =>
    sameFile(at, file) ||
    real(at) === real(folder) ||
    // Its name on a path that leads nowhere: an earlier call may have moved the shell.
    (path.basename(at).toLowerCase() === name && !existsSync(at));
  const rootReaches = (root: string, walk?: SearchWalk): boolean => {
    if (!reaches(root, file)) return false;
    const below = path.relative(real(root), real(file)).split(path.sep);
    return !(walk?.skipsHidden && below.some((part) => part.startsWith('.')));
  };
  const patternReaches = (pattern: string, asRoot: boolean): boolean => {
    for (let at = real(file); ; at = path.dirname(at)) {
      if (path.matchesGlob(at, pattern)) return true;
      const isAbove = at !== real(file) && at !== real(folder);
      if ((isAbove && !asRoot) || path.dirname(at) === at) return false;
    }
  };
  return {
    holds: holdsPath,
    holdsPath,
    searchReaches: rootReaches,
    rootReaches,
    patternReaches,
    linksReach: () => false,
  };
}

/** Whether a shell command reads the file. */
function commandReads(command: string, base: string, file: string): boolean {
  const tests = testsFor(file);
  // Names piped to `xargs` or a loop are opened by what comes after.
  const namesAreOpened = /\bxargs\b|\bread\b/.test(command);
  let copies = false;
  const named = commandReachesPlace(command, base, tests, (segment, pathsOf) => {
    const { verb, args } = commandOf(segment);
    if (COPIES_A_TREE.has(verb) || (verb === 'git' && args.some((arg) => GIT_PRINTS.has(arg)))) {
      const words = args.filter((arg) => !arg.startsWith('-'));
      const roots =
        verb === 'git' ? (pathsOf('.') ?? [base]) : words.flatMap((w) => pathsOf(w) ?? []);
      copies ||= roots.some((root) => reaches(root, file)) && (verb !== 'git' || tracked(file));
    }
    return namesAreOpened || !NAMES_ONLY.has(verb) || args.some((arg) => RUNS_MORE.test(arg));
  });
  return named || copies;
}

/**
 * Whether a call reads a file.
 *
 * @param call - The call.
 * @param file - The file's own path.
 */
export function callReadsFile(call: LocalCall, file: string): boolean {
  const kind = localCallKind(call.runtime, call.toolName);
  if (kind === undefined || kind === 'list') return false;
  if (kind === 'shell') {
    const fields = fieldsOf(call.input);
    // Text that opens like JSON and does not parse cannot be judged.
    if (!fields && typeof call.input === 'string' && /^\s*[{[]/.test(call.input)) return true;
    const shell = shellCommandOf(fields ?? call.input);
    const base = shell?.cwd ?? call.cwd;
    return !shell || !base || commandReads(shell.command, base, file);
  }
  const targets = localReadTargetsOf(call.runtime, call.toolName, call.input, call.cwd);
  if (targets === undefined || targets === 'unsure') return true;
  if (kind === 'file') return targets.files.some((target) => sameFile(target, file));
  return targets.roots.some((root) => reaches(root, file)) && searchCouldMatch(call.input, file);
}
