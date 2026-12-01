/**
 * The shell guard's rule for writes it can't read exactly (DOR-5469): a command whose written-to
 * word the reader doesn't know exactly (`word-exactness.ts`), or whose shell text the reader can't
 * follow, is `unclear`. A write target is read exactly, or it doesn't count as read.
 *
 * Nothing refuses on this yet. `shellWriteVerdict` doesn't call it, and the conformance suite
 * (`__tests__/shell-guard-conformance.test.ts`) and the count-only dry run
 * (`scripts/shell-guard-dry-run.ts`) say what it would answer.
 *
 * @module services/runtimes/claude-code/shell-guard/exact-targets
 */
import path from 'node:path';
import { writtenWords, type ShellGuardRoots } from './shell-check.js';
import { commandOf, readCommand, SHELLS, type ReadCommand } from './shell-command.js';
import type { ShellSegment } from './shell-words.js';
import type { UnclearWhy, UnmodelledForm } from './word-exactness.js';

/** The longest command read; a longer one is `unreadable`, which is the write check's to say. */
const MAX_COMMAND = 256 * 1024;

/** Commands that copy or move what a `find -exec` hands them, to a place this can't read. */
const FIND_COPIERS = new Set(['cp', 'mv', 'install', 'rsync', 'ln', 'tee', 'dd']);

/** What one shell call adds beyond its text. */
export interface ShellCall {
  /**
   * The folder this call really starts in. Left out, the launch's folder is taken, as today;
   * `null` means the runtime didn't say, so no relative word can be read exactly.
   */
  start?: string | null;
  /** Whether the shell may be zsh, whose subscripts and qualifiers bash doesn't have. */
  zsh?: boolean;
}

/** Why a command's writes can't be read exactly, with the form's kind for `unmodelled-form`. */
export interface UnclearWriteDetail {
  why: UnclearWhy;
  form?: UnmodelledForm;
}

/**
 * Why a command's writes can't be read exactly, or `undefined` when they can.
 *
 * @param command - The command line.
 * @param roots - This launch's folders.
 * @param call - What the runtime says about this call.
 */
export function unclearWrite(
  command: string,
  roots: ShellGuardRoots,
  call: ShellCall = {}
): UnclearWhy | undefined {
  return unclearWriteDetail(command, roots, call)?.why;
}

/**
 * {@link unclearWrite}, with the kind of form for `unmodelled-form`, for counting.
 *
 * @param command - The command line.
 * @param roots - This launch's folders.
 * @param call - What the runtime says about this call.
 */
export function unclearWriteDetail(
  command: string,
  roots: ShellGuardRoots,
  call: ShellCall = {}
): UnclearWriteDetail | undefined {
  if (command.length > MAX_COMMAND) return undefined;
  // `<>` opens a file to read and write; this reader doesn't take it as a write yet.
  if (/(?:^|[^<\\])\d*<>/.test(command)) return { why: 'unmodelled-form', form: 'open-read-write' };
  if (call.zsh && /[*?\]]\([^)]*\)/.test(command)) {
    return { why: 'unmodelled-form', form: 'zsh-qualifier' };
  }
  const cwd = call.start ?? roots.cwd;
  const read = readCommand(command, { ...roots, cwd });
  for (const [index, { segment, cwd: standing }] of read.segments.entries()) {
    const previous = segment.pipedFrom ?? read.segments[index - 1]?.segment;
    const why =
      bodyUnclear(segment, read, standing, command) ??
      feedUnclear(segment, previous, read, standing) ??
      writesUnclear(segment, previous, read, standing, call);
    if (why) return why;
  }
  return undefined;
}

/** Why a word the reader resolves isn't exact. */
function wordWhy(read: ReadCommand, word: string, cwd: string): UnclearWriteDetail | undefined {
  const resolved = read.resolve(word, { pieces: false, writingFrom: cwd });
  if (!resolved?.unclear) return undefined;
  return { why: resolved.unclear, ...(resolved.form ? { form: resolved.form } : {}) };
}

/** A reason with no form. */
const because = (why: UnclearWhy): UnclearWriteDetail => ({ why });

/** The words a command writes to, judged. */
function writesUnclear(
  segment: ShellSegment,
  previous: ShellSegment | undefined,
  read: ReadCommand,
  cwd: string,
  call: ShellCall
): UnclearWriteDetail | undefined {
  const { verb, args } = commandOf(segment);
  // What `find -exec` hands a copier or mover lands where this can't read.
  const execAt = args.findIndex((arg) => /^-(exec|execdir|ok|okdir)$/.test(arg));
  if (verb === 'find' && FIND_COPIERS.has(path.basename(args[execAt + 1] ?? ''))) {
    return because('set-at-run-time');
  }
  for (const { word, pieces } of writtenWords(segment, previous)) {
    // A script's text is another language; the write check reads its named paths.
    if (pieces) continue;
    // `xargs -I {}` and `find -exec … {}` fill this in as they run.
    if (word.includes('{}')) return because('set-at-run-time');
    const why = wordWhy(read, word, cwd);
    if (why) return why;
    if (call.start === null && !isAbsoluteSpelling(word)) return because('unclear-folder');
    if (call.zsh && /\$\{?[A-Za-z_]\w*\}?(?:\[|:[A-Za-z])/.test(word)) {
      return { why: 'unmodelled-form', form: 'zsh-subscript' };
    }
  }
  return undefined;
}

/** Whether a word names a path from the root or a home, whatever folder the call starts in. */
function isAbsoluteSpelling(word: string): boolean {
  return /^(?:\/|~|\$\{?(?:HOME|TMPDIR)\b)/.test(word);
}

/**
 * Shell text the reader takes as commands of its own: `eval`, `sh -c`, `source`, and a shell fed
 * on its input. Text built while the command runs can't be read.
 */
function bodyUnclear(
  segment: ShellSegment,
  read: ReadCommand,
  cwd: string,
  command: string
): UnclearWriteDetail | undefined {
  const { verb, args } = commandOf(segment);
  if (verb === 'env' || segment.words.some((word, i) => word === 'env' && i === 0)) {
    if (segment.words.some((word) => /^(?:-S|-C|--split-string|--chdir)/.test(word))) {
      return { why: 'unmodelled-form', form: 'env-split' };
    }
  }
  const shell = SHELLS.has(verb);
  if (verb !== 'eval' && !shell && verb !== 'source' && verb !== '.') return undefined;
  // `source <(…)` and `bash <(…)`: the body comes from a command.
  if (/[<>]\(/.test(command)) return because('substitution');
  if (verb === 'source' || verb === '.') {
    return args[0] === undefined ? because('substitution') : wordWhy(read, args[0], cwd);
  }
  const bodies = shell ? args.filter((_, i) => /^-[A-Za-z]*c$/.test(args[i - 1] ?? '')) : args;
  for (const body of shell && bodies.length === 0 ? args : bodies) {
    const why = wordWhy(read, body, cwd);
    if (why) return why;
  }
  return undefined;
}

/** A shell or a writer fed by a command whose output this can't read. */
function feedUnclear(
  segment: ShellSegment,
  previous: ShellSegment | undefined,
  read: ReadCommand,
  cwd: string
): UnclearWriteDetail | undefined {
  const { verb, viaXargs } = commandOf(segment);
  const fedShell = SHELLS.has(verb) && segment.pipedFrom !== undefined;
  const fedWriter = viaXargs && writtenWords(segment, previous).length > 0;
  if (!fedShell && !fedWriter) return undefined;
  if (!previous) return because('set-at-run-time');
  const feeder = commandOf(previous);
  // Only a literal `echo` or `printf` says what comes down the pipe.
  if (feeder.verb !== 'echo' && feeder.verb !== 'printf') return because('set-at-run-time');
  for (const word of feeder.args) {
    const why = wordWhy(read, word, cwd);
    if (why) return why;
  }
  return undefined;
}
