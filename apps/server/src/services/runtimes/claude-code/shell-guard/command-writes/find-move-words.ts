/**
 * The words a few commands write to, read from their arguments: `find`'s starting folders and
 * what it removes, and what `mv` takes from where it is. Split from `shell-check.ts` (DOR-5023).
 *
 * @module services/runtimes/claude-code/shell-guard/command-writes/find-move-words
 */
import path from 'node:path';
import { INTERPRETERS } from '../shell-command.js';

/** Commands that change every file they name. */
export const WRITERS = new Set([
  'rm',
  'rmdir',
  'unlink',
  'shred',
  'tee',
  'touch',
  'ln',
  'mkdir',
  'chmod',
  'chown',
  'truncate',
]);

/** The folders a `find` starts in, past the options that may come before them. */
export function findStarts(args: readonly string[]): string[] {
  const starts: string[] = [];
  let i = 0;
  // Options that come before the paths: -H -L -P -E -X -s -x, `-D x`, `-O n` or `-On`, BSD's `-f path`.
  for (; i < args.length; i++) {
    const arg = args[i]!;
    if (/^-[HLPEXsx]+$/.test(arg) || /^-O\d+$/.test(arg)) continue;
    if (arg === '-D' || arg === '-O') i++;
    else if (arg === '-f') starts.push(args[++i] ?? '');
    else break;
  }
  for (; i < args.length && !args[i]!.startsWith('-') && args[i] !== '!' && args[i] !== '('; i++) {
    starts.push(args[i]!);
  }
  return starts;
}

/** Whether a `find` removes what it matches: `-delete`, or an `-exec` that writes. */
export function findDeletes(args: readonly string[]): boolean {
  const execAt = args.findIndex((arg) => /^-(exec|execdir|ok|okdir)$/.test(arg));
  const execVerb = execAt === -1 ? '' : path.basename(args[execAt + 1] ?? '');
  return args.includes('-delete') || WRITERS.has(execVerb) || INTERPRETERS.has(execVerb);
}

/** The words of a `find` that would change files: its starting folders and what it looks for. */
export function findTargets(args: readonly string[]): string[] {
  if (!findDeletes(args)) return [];
  const starts = findStarts(args);
  const names = args.filter((_, i) => /^-i?name$/.test(args[i - 1] ?? ''));
  return [...starts, ...starts.flatMap((start) => names.map((name) => `${start}/${name}`))];
}

/** What a `mv` takes from where it is: every operand but where it lands, the last or `-t`'s. */
export function moveSources(args: readonly string[]): string[] {
  const operands: string[] = [];
  let into: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    const short = /^-[A-Za-z]*t(.*)$/.exec(arg);
    if (short || arg === '--target-directory') into = (short?.[1] || args[++i]) ?? '';
    else if (arg.startsWith('--target-directory=')) into = arg.slice('--target-directory='.length);
    else if (!arg.startsWith('-')) operands.push(arg);
  }
  return into === undefined ? operands.slice(0, -1) : operands;
}
