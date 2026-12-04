/**
 * What the dry run says about a `$(…)` that made a write unclear (DOR-5469): which program a
 * `NAME=$(…)` runs, and why a `date` or `mktemp` in the command wasn't read without running it.
 *
 * Counts only: each answer is a fixed category name, never text from the command.
 *
 * @module server/scripts/shell-guard-dry-run-substitutions
 */
import {
  KNOWN_OUTPUT,
  mktempPlace,
} from '../services/runtimes/claude-code/shell-guard/known-outputs.js';
import { knownOutputs } from '../services/runtimes/claude-code/shell-guard/word-exactness.js';

/** Programs a `NAME=$(…)` commonly runs, counted by name; any other counts as `other`. */
const NAMED_PROGRAMS = new Set([
  'git',
  'pwd',
  'dirname',
  'basename',
  'realpath',
  'readlink',
  'date',
  'mktemp',
  'cat',
  'ls',
  'find',
  'head',
  'tail',
  'jq',
  'node',
  'python',
  'python3',
  'echo',
  'printf',
  'which',
  'command',
  'gh',
  'pnpm',
  'npm',
  'grep',
  'sed',
  'awk',
  'cut',
  'tr',
  'wc',
  'sort',
  'uuidgen',
  'hostname',
]);

/**
 * The program the first `NAME=$(…)` in a command runs, by a fixed name or `other`: counts only.
 *
 * @param command - The command line.
 */
export function substitutionProgram(command: string): string {
  const program = /\b[A-Za-z_]\w*=["']?\$\(\s*([\w./-]+)/.exec(command)?.[1];
  const name = program?.split('/').pop() ?? '';
  return NAMED_PROGRAMS.has(name) ? name : 'other';
}

/**
 * Why a `date` or `mktemp` in a command wasn't read without running it:
 *
 * - `date-sets-clock`: `-s`, `--set` or a bare time, which set the clock.
 * - `date-no-format`: no `+FORMAT`.
 * - `date-format-code`: a code outside the closed set, or a width, `E` or `O` form.
 * - `date-format-text`: only known codes, but text around them other than `-`, `_` and `:`.
 * - `date-flag`: another option (any long one, or one after the format), or an option value
 *   with a `$`, backtick or backslash.
 * - `mktemp-platform-form`: a form GNU and BSD read differently (`-t` with a folder, a `/` in a
 *   name under one).
 * - `mktemp-flag`: an option this doesn't read.
 * - `mktemp-template`: a template this doesn't read (`~`, single quotes, a `$(…)`).
 * - `own-program`, `path-set`, `clock-set`: the command defines the program, or sets `PATH` or
 *   `TZ`/`LC_*`.
 * - `other-form`: a backtick, a space inside `$(`, a program named by a path the reader doesn't
 *   take (any but `/bin/date`), or another form the reader doesn't take.
 * - `read`: every one was read; something else made the write unclear.
 */
export type OutputMiss =
  | 'date-sets-clock'
  | 'date-no-format'
  | 'date-format-code'
  | 'date-format-text'
  | 'date-flag'
  | 'mktemp-platform-form'
  | 'mktemp-flag'
  | 'mktemp-template'
  | 'own-program'
  | 'path-set'
  | 'clock-set'
  | 'other-form'
  | 'read';

/** Every `date` or `mktemp` a command runs inside `$(…)` or backticks, with its arguments. */
const OUTPUT_USE = /(\$\(|`)(\s*)(\/bin\/|\/usr\/bin\/)?(date|mktemp)\b([^)`]*)/g;

/** The `date` codes the reader reads, as `known-outputs.ts` lists them. */
const READ_DATE_CODES = /^[YCyGgmdjHMSsuwUWVFTRz%]$/;

/** `date` options that take a value, read or not. */
const DATE_VALUED = new Set(['-d', '-r', '-v', '-f', '--date', '--reference', '--file']);

/**
 * Why the first `date` or `mktemp` the reader didn't read was left out, or `undefined` when the
 * command runs neither: counts only.
 *
 * @param command - The command line.
 */
export function outputMiss(command: string): OutputMiss | undefined {
  const assigned = new Set(
    [...command.matchAll(/(?:^|[\s;&|(])([A-Za-z_]\w*)\+?=/g)].map((found) => found[1]!)
  );
  const allowed = knownOutputs(command, assigned);
  const unshadowed = knownOutputs(command, new Set());
  let seen = false;
  for (const found of command.matchAll(OUTPUT_USE)) {
    seen = true;
    const [, opener, space, folder, program, args] = found as unknown as string[];
    if (opener === '`' || space) return 'other-form';
    if (folder && `${folder}${program}` !== '/bin/date') return 'other-form';
    const name = program as 'date' | 'mktemp';
    KNOWN_OUTPUT.lastIndex = found.index;
    if (KNOWN_OUTPUT.exec(command)) {
      if (allowed[name]) continue;
      if (!unshadowed[name]) return 'own-program';
      return assigned.has('PATH') ? 'path-set' : 'clock-set';
    }
    return name === 'date' ? dateMiss(args!) : mktempMiss(args!);
  }
  return seen ? 'read' : undefined;
}

/** Why `date` with these arguments isn't read. */
function dateMiss(args: string): OutputMiss {
  const words = args.trim().split(/\s+/).filter(Boolean);
  const loose: string[] = [];
  for (let at = 0; at < words.length; at++) {
    const word = words[at]!;
    if (word === '-s' || word.startsWith('--set')) return 'date-sets-clock';
    if (DATE_VALUED.has(word)) at += 1;
    else if (!word.startsWith('-')) loose.push(word);
  }
  const format = loose.find((word) => /^['"]?\+/.test(word));
  if (loose.some((word) => word !== format)) return 'date-sets-clock';
  if (!format) return 'date-no-format';
  const text = format.replace(/^['"]?\+/, '').replace(/['"]$/, '');
  const codes = [...text.matchAll(/%(.?)/g)].map((found) => found[1] ?? '');
  if (codes.length === 0 || codes.some((code) => !READ_DATE_CODES.test(code))) {
    return 'date-format-code';
  }
  return /^(?:%.|[-_:])+$/.test(text) ? 'date-flag' : 'date-format-text';
}

/** Why `mktemp` with these arguments isn't read. */
function mktempMiss(args: string): OutputMiss {
  const words = args.trim().split(/\s+/).filter(Boolean);
  const known = /^(?:-[dqutp]|--directory|--quiet|--dry-run|--tmpdir(?:=.*)?)$/;
  if (words.some((word) => word.startsWith('-') && !known.test(word))) return 'mktemp-flag';
  if (mktempPlace(`mktemp ${words.join(' ')}`) === null) return 'mktemp-platform-form';
  return 'mktemp-template';
}
