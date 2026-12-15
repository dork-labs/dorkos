/**
 * The shell guard's rule for writes it can't read exactly (DOR-5469): a command whose written-to
 * word the reader doesn't know exactly (`word-exactness.ts`), or whose shell text the reader can't
 * follow, is `unclear`. A write target is read exactly, or it doesn't count as read.
 *
 * The guard refuses an `unclear` write on every runtime whose launch sets `unclearRefuses`
 * (`refusal-words.ts` decides and words it). The conformance suite
 * (`__tests__/shell-guard-conformance.test.ts`) pins its answers, and the count-only dry run
 * (`scripts/shell-guard-dry-run.ts`) counts them on recorded commands.
 *
 * @module services/runtimes/claude-code/shell-guard/exact-targets
 */
import { lstatSync } from 'node:fs';
import path from 'node:path';
import { writtenWords, type ShellGuardRoots } from './shell-check.js';
import {
  commandOf,
  readCommand,
  SHELLS,
  type ReadCommand,
  type RunTimeSetter,
} from './shell-command.js';
import { FILLED } from './shell-substitution.js';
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
  /**
   * The shell that runs the command, a fact the runtime records. zsh has glob qualifiers and
   * subscripts bash doesn't; an unknown shell leaves every such form unclear.
   */
  shell?: ShellKind;
}

/** A shell the reader knows by name; `unknown` when the runtime can't say which runs. */
export type ShellKind = 'bash' | 'zsh' | 'sh' | 'unknown';

/** What set a name, or filled in a word, while the command runs, for counting only. */
export type SetterKind = RunTimeSetter | 'find-exec' | 'placeholder' | 'piped-feed';

/** Why a command's writes can't be read exactly, with what kind of form or setter. */
export interface UnclearWriteDetail {
  why: UnclearWhy;
  form?: UnmodelledForm;
  setter?: SetterKind;
}

/**
 * zsh glob qualifiers that only select or sort the glob's matches, which the reader reads as the
 * glob itself: file types and permissions, `^` and `-`, the `M T N D n` flags, `o`/`O` with a sort
 * key, and `[n]` or `[n,m]`. Anything else, `e` and `+` above all, runs code or takes an argument.
 */
const PURE_QUALIFIER = /^(?:[/.@=p*%rwxAIERWXsStUG^\-MTNDn]|[oO][nLlamcdN]|\[-?\d+(?:,-?\d+)?\])+$/;

/**
 * Why a command's writes can't be read exactly, or `undefined` when they can.
 *
 * @param command - The command line.
 * @param roots - This launch's folders.
 * @param call - What the runtime says about this call.
 * @internal Exported for testing.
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

/** Why a word the reader resolves isn't exact, for the shell that runs it. */
function wordWhy(
  read: ReadCommand,
  word: string,
  cwd: string,
  shell: ShellKind = 'bash'
): UnclearWriteDetail | undefined {
  let resolved;
  try {
    resolved = read.resolve(word, { pieces: false, writingFrom: cwd });
  } catch {
    // A bracket form left open, which the write check refuses on its own.
    return { why: 'unmodelled-form', form: 'unclosed-bracket' };
  }
  if (resolved?.unclear) {
    return {
      why: resolved.unclear,
      ...(resolved.form ? { form: resolved.form } : {}),
      ...(resolved.setter ? { setter: resolved.setter } : {}),
    };
  }
  // zsh filters the glob by its qualifier; bash refuses the `(`, so the command doesn't run.
  const qualifier = resolved?.qualifier;
  if (qualifier === undefined || shell === 'bash' || shell === 'sh') return undefined;
  if (shell === 'zsh' && PURE_QUALIFIER.test(qualifier)) return undefined;
  return { why: 'unmodelled-form', form: 'zsh-qualifier' };
}

/** A reason with no form. */
const because = (why: UnclearWhy, setter?: SetterKind): UnclearWriteDetail => ({
  why,
  ...(setter ? { setter } : {}),
});

/** Commands whose written-to words name no file they put content in. */
const NO_CONTENT = new Set(['rm', 'rmdir', 'unlink', 'chmod', 'chown', 'chgrp', 'mkdir']);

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
    return because('set-at-run-time', 'find-exec');
  }
  for (const { word, pieces, whole, takes } of writtenWords(segment, previous)) {
    // A script's text is another language; the write check reads its named paths.
    if (pieces) continue;
    // A word a `$(…)` fills counts where the command puts content in what it names.
    const filled = word === FILLED && !segment.redirects.includes(word);
    if (filled && (whole || takes || NO_CONTENT.has(verb))) continue;
    // A link's source is only read; its name is what it makes.
    if (filled && verb === 'ln' && word !== args.at(-1)) continue;
    // `xargs -I {}` and `find -exec … {}` fill this in as they run.
    if (word.includes('{}')) return because('set-at-run-time', 'placeholder');
    const why = wordWhy(read, word, cwd, call.shell);
    if (why) return why;
    // As its variables spell it too: `$X/..` with `X` a link climbs the same way (Security).
    const spelled = read.resolve(word, { pieces: false, writingFrom: cwd })?.spelled ?? [];
    if ([word, ...spelled].some((one) => linkThenParent(one, cwd, read))) {
      return { why: 'unmodelled-form', form: 'link-then-parent' };
    }
    if (call.start === null && !isAbsoluteSpelling(word)) return because('unclear-folder');
    const zshMay = call.shell === 'zsh' || call.shell === 'unknown';
    if (zshMay && /\$\{?[A-Za-z_]\w*\}?(?:\[|:[A-Za-z])/.test(word)) {
      return { why: 'unmodelled-form', form: 'zsh-subscript' };
    }
  }
  return undefined;
}

/**
 * Whether a word climbs out of a link with `..`: the shell takes that `..` from where the link
 * really points, while the reader folds it away as written, so the two name different places. Only
 * the folder a `..` climbs out of matters; a link further up names the same place either way.
 */
function linkThenParent(word: string, cwd: string, read: ReadCommand): boolean {
  const parts = word.split('/');
  if (!parts.includes('..')) return false;
  const base = read.resolve(parts[0] === '' ? '/' : '.', { pieces: false, writingFrom: cwd });
  const stack: string[] = [base?.paths[0] ?? cwd];
  for (const part of parts[0] === '' ? parts.slice(1) : parts) {
    if (part === '' || part === '.') continue;
    if (part !== '..') {
      stack.push(path.join(stack.at(-1)!, part));
      continue;
    }
    const left = stack.length > 1 ? stack.pop()! : stack[0]!;
    try {
      if (lstatSync(left).isSymbolicLink()) return true;
    } catch {
      // Not there yet: nothing to climb out of.
    }
  }
  return false;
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
  if (!previous) return because('set-at-run-time', 'piped-feed');
  const feeder = commandOf(previous);
  // Only a literal `echo` or `printf` says what comes down the pipe.
  if (feeder.verb !== 'echo' && feeder.verb !== 'printf') {
    return because('set-at-run-time', 'piped-feed');
  }
  for (const word of feeder.args) {
    const why = wordWhy(read, word, cwd);
    if (why) return why;
  }
  return undefined;
}
