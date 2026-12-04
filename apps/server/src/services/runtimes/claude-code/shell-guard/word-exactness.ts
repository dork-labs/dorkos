/**
 * Whether the shell reader knows a word's value exactly, and if not, why.
 *
 * The reader (`shell-command.ts`) turns a word into paths as best it can. When the shell would
 * build part of a word in a way the reader can't follow, it keeps that part as text, which is a
 * fair guess for some readers and a hole for others. This module says which words those are, so
 * each reader can choose. Turn marks and the load gate don't look. The shell guard refuses a write
 * to a word that isn't exact.
 *
 * Pure functions of a word's text, its parse facts and what the command sets. They never read the
 * disk and never throw.
 *
 * @module services/runtimes/claude-code/shell-guard/word-exactness
 */
import { KNOWN_OUTPUT, mktempPlace, PLAIN_VALUE } from './known-outputs.js';
import { closingBrace } from './shell-expansion.js';
import type { ShellSegment, WordFacts } from './shell-words.js';

/**
 * Why a word isn't read exactly:
 *
 * - `unknown-name`: a variable the command doesn't set and the launch didn't pass, a shell-owned
 *   one, or a positional parameter.
 * - `set-at-run-time`: a variable the command sets in a way the reader doesn't follow (`read`,
 *   `+=`, from `$(…)`, two different values and the like).
 * - `unmodelled-form`: a `${…}` form, a `~` form or a quoting the reader doesn't decode.
 * - `substitution`: `$(…)`, backticks, `$((…))` or `$[…]`.
 * - `unclear-folder`: a relative word, after a `cd` the reader couldn't follow.
 */
export type UnclearWhy =
  'unknown-name' | 'set-at-run-time' | 'unmodelled-form' | 'substitution' | 'unclear-folder';

/** What the reader knows of one variable name. */
export interface NameState {
  /** Set when the value can't be known. */
  why?: UnclearWhy;
  /** Whether the known value is empty: `maybe` for a list that holds an empty value. */
  empty?: 'yes' | 'no' | 'maybe';
  /** Every value it can hold, when known: a list's, or the one it was given. */
  values?: readonly string[];
}

/**
 * Names the shell sets itself, whose value at a given point the reader can't follow, even when
 * the launch's environment holds one: `_` is the last argument, `OLDPWD` the folder before the last
 * `cd`, `CDPATH` and `IFS` change how a word splits or where `cd` goes. `PWD` is read only in the
 * forms the reader maps to the working folder (`$PWD`, `${PWD}`, `$(pwd)`).
 */
const SHELL_OWNED = new Set(['_', 'OLDPWD', 'CDPATH', 'IFS', 'SHLVL']);

/** Names the shell sets to a number: a number can't steer a path anywhere. */
const NUMBER_NAMES = new Set(['RANDOM', 'SECONDS', 'LINENO', 'PPID', 'UID', 'EUID', 'BASHPID']);

/** Special parameters that are a number: `$$`, `$?`, `$#`, `$!`. */
const NUMBER_SPECIALS = '$?#!';

/** How deep `${A:-${B:-…}}` defaults are followed before the form counts as unmodelled. */
const MAX_DEPTH = 8;

const NAME = /[A-Za-z_]\w*/y;

/**
 * The state of a name, given what the command sets.
 *
 * @param name - The variable's name.
 * @param known - The reader's view: run-time names, list values and known values.
 */
export function nameState(
  name: string,
  known: {
    runTime: { has: (name: string) => boolean };
    lists: ReadonlyMap<string, readonly string[]>;
    vars: Readonly<Record<string, string | undefined>>;
  }
): NameState {
  if (known.runTime.has(name)) return { why: 'set-at-run-time' };
  if (SHELL_OWNED.has(name)) return { why: 'unknown-name' };
  const list = known.lists.get(name);
  if (list) return { empty: list.includes('') ? 'maybe' : 'no', values: list };
  const value = known.vars[name];
  if (value !== undefined) return { empty: value === '' ? 'yes' : 'no', values: [value] };
  if (NUMBER_NAMES.has(name)) return { empty: 'no' };
  return { why: 'unknown-name' };
}

/** Which `$(…)` outputs the command lets this read without running them ({@link KNOWN_OUTPUT}). */
export interface KnownOutputs {
  /** No `date` of the command's own, and no `PATH`, `TZ` or `LC_*` set by it. */
  date: boolean;
  /** No `mktemp` of the command's own, and no `PATH` set by it. */
  mktemp: boolean;
  /**
   * No `TMPDIR` anywhere in the command, so `mktemp`'s temp folder is the same at every point: a
   * loop, a `declare -n` or a subscript can set it in ways the reader doesn't follow.
   */
  tempFolder: boolean;
  /** No `basename` of the command's own, and no `PATH` set by it. */
  basename: boolean;
}

/** None: every `$(…)` is a substitution. */
const NO_KNOWN_OUTPUTS: KnownOutputs = {
  date: false,
  mktemp: false,
  tempFolder: false,
  basename: false,
};

/**
 * Which known outputs a command leaves as the real programs' own.
 *
 * @param command - The command line.
 * @param assigned - Every name the command assigns.
 */
export function knownOutputs(command: string, assigned: ReadonlySet<string>): KnownOutputs {
  const own = (name: string) =>
    new RegExp(
      String.raw`(?:^|[\s;&|(){}])(?:function\s+${name}\b|${name}\s*\(\s*\)|alias\s+${name}=)`
    ).test(command);
  const path = assigned.has('PATH');
  const clock = assigned.has('TZ') || [...assigned].some((name) => name.startsWith('LC_'));
  return {
    date: !own('date') && !path && !clock,
    mktemp: !own('mktemp') && !path,
    tempFolder: !/\bTMPDIR\b/.test(command),
    basename: !own('basename') && !path,
  };
}

/**
 * Why a word isn't read exactly, or `undefined` when it is.
 *
 * @param word - The word as parsed, quotes removed.
 * @param facts - What the parse knows about it beyond its text.
 * @param state - The state of a variable name.
 * @param outputs - Which `$(…)` outputs are read without running them; none when left out.
 */
export function wordUnclear(
  word: string,
  facts: WordFacts | undefined,
  state: (name: string) => NameState,
  outputs: KnownOutputs = NO_KNOWN_OUTPUTS
): UnclearWhy | undefined {
  if (facts?.cut) return 'substitution';
  if (facts?.undecoded) return 'unmodelled-form';
  // `~+`, `~-`, `~user` and zsh's `~name` open into a folder the reader doesn't know.
  if (/^~[^/]/.test(word)) return 'unmodelled-form';
  const literal = new Set(facts?.literal ?? []);
  return scan(word, 0, word.length, literal, { state, outputs }, 0);
}

/** What a scan judges names and outputs by. */
interface Judge {
  state: (name: string) => NameState;
  outputs: KnownOutputs;
}

/**
 * Whether a {@link KNOWN_OUTPUT} is read without running it, or why its argument isn't. Names in
 * a `mktemp` or `basename` argument must be exact, never `PWD`, which this reads only as the
 * folder a word stands in, and hold only a {@link PLAIN_VALUE}: a loop's value is put into the
 * `$(…)` as written, and a `-` first makes an option. A `mktemp` in the temp folder needs that
 * folder known: `/tmp` when the shell's environment has none, never an empty one or one the
 * command sets. A named folder can't be empty.
 */
function outputRead(
  groups: Record<string, string | undefined>,
  judge: Judge
): boolean | UnclearWhy {
  if (groups.date !== undefined) return judge.outputs.date;
  const text = groups.mktemp ?? groups.base;
  if (text === undefined) return false;
  if (groups.mktemp !== undefined) {
    const place = mktempPlace(groups.mktemp);
    if (!judge.outputs.mktemp || place === null) return false;
    const temp = judge.state('TMPDIR');
    if (place.temp && !judge.outputs.tempFolder) return false;
    if (place.temp && temp.why !== 'unknown-name' && temp.empty !== 'no') return temp.why ?? false;
    for (const [, name] of (place.folder ?? '').matchAll(/\$\{?([A-Za-z_]\w*)/g)) {
      const folder = judge.state(name!);
      if (!folder.why && folder.empty !== 'no') return false;
    }
  } else if (!judge.outputs.basename) return false;
  for (const [, name] of text.matchAll(/\$\{?([A-Za-z_]\w*)/g)) {
    if (name === 'PWD') return false;
    const { why, values } = judge.state(name!);
    if (why) return why;
    if (values?.some((value) => !PLAIN_VALUE.test(value))) return false;
  }
  return true;
}

/** {@link wordUnclear} over `word[from, to)`, `depth` defaults deep. */
function scan(
  word: string,
  from: number,
  to: number,
  literal: ReadonlySet<number>,
  judge: Judge,
  depth: number
): UnclearWhy | undefined {
  const { state } = judge;
  for (let at = from; at < to; at++) {
    const char = word[at];
    if (literal.has(at)) continue;
    if (char === '`') return 'substitution';
    if (char !== '$') continue;
    const next = word[at + 1] ?? '';
    // Old-style arithmetic, `$[1+1]`, which the shell works out.
    if (next === '[') return 'substitution';
    if (next === '(') {
      // `$(pwd)` is the working folder, which the reader follows.
      if (word.startsWith('$(pwd)', at)) {
        at += 5;
        continue;
      }
      KNOWN_OUTPUT.lastIndex = at;
      const known = KNOWN_OUTPUT.exec(word);
      const read = known ? outputRead(known.groups ?? {}, judge) : false;
      if (read === true) {
        at += known![0].length - 1;
        continue;
      }
      if (read) return read;
      return 'substitution';
    }
    if (next === '{') {
      const braced = bracedForm(word, at, literal, judge, depth);
      if (typeof braced === 'string') return braced;
      at = braced - 1;
      continue;
    }
    NAME.lastIndex = at + 1;
    const name = NAME.exec(word)?.[0];
    if (name !== undefined) {
      const why = name === 'PWD' ? undefined : state(name).why;
      if (why) return why;
      at += name.length;
      continue;
    }
    if (NUMBER_SPECIALS.includes(next) && next !== '') {
      at += 1;
      continue;
    }
    // `$1`, `$@`, `$*`, `$-`, `$0`: the command's arguments and the shell's own.
    if (/[0-9@*-]/.test(next)) return 'unknown-name';
    // A `$` before anything else is a `$` in the shell too.
  }
  return undefined;
}

/**
 * A `${…}` that starts at `dollar`: where it ends, or why it isn't read exactly.
 */
function bracedForm(
  word: string,
  dollar: number,
  literal: ReadonlySet<number>,
  judge: Judge,
  depth: number
): number | UnclearWhy {
  const { state } = judge;
  if (depth >= MAX_DEPTH) return 'unmodelled-form';
  const open = dollar + 2;
  NAME.lastIndex = open;
  const name = NAME.exec(word)?.[0];
  // `${#x}`, `${!x}`, `${1}`, `${@}` and the rest: lengths, indirection and arguments.
  if (name === undefined)
    return /[0-9@*]/.test(word[open] ?? '') ? 'unknown-name' : 'unmodelled-form';
  const after = open + name.length;
  if (word[after] === '}') {
    const why = name === 'PWD' ? undefined : state(name).why;
    return why ?? after + 1;
  }
  const colon = word[after] === ':';
  const op = word[colon ? after + 1 : after] ?? '';
  if (!'-=?+'.includes(op) || op === '') return 'unmodelled-form';
  const close = closingBrace(word, after);
  if (close === -1) return 'unmodelled-form';
  // `PWD` past the plain forms isn't mapped to the working folder.
  const named = name === 'PWD' ? { why: 'unknown-name' as const } : state(name);
  // Whether it is set at all decides which side the shell takes.
  if (named.why) return named.why;
  const maybeEmpty = colon && named.empty !== 'no';
  const takesWord = op === '+' ? named.empty !== 'yes' || !colon : op === '?' ? false : maybeEmpty;
  if (takesWord) {
    const inner = scan(word, colon ? after + 2 : after + 1, close, literal, judge, depth + 1);
    if (inner) return inner;
  }
  return close + 1;
}

/**
 * Merge what two parses of the same word text say: a `$` stays literal only when both kept it.
 */
function mergeFacts(a: WordFacts | undefined, b: WordFacts | undefined): WordFacts | undefined {
  const literal = (a?.literal ?? []).filter((at) => b?.literal?.includes(at));
  const merged: WordFacts = {
    ...(literal.length > 0 ? { literal } : {}),
    ...(a?.cut || b?.cut ? { cut: true as const } : {}),
    ...(a?.undecoded || b?.undecoded ? { undecoded: true as const } : {}),
    ...((a?.qualifier ?? b?.qualifier) !== undefined
      ? { qualifier: (a?.qualifier ?? b?.qualifier)! }
      : {}),
  };
  return Object.keys(merged).length > 0 ? merged : undefined;
}

/**
 * Every word and redirect target the command holds, with its parse facts. A text that appears
 * more than once keeps only what every appearance agrees on.
 *
 * @param segments - The command's segments, nested ones included.
 */
export function factsByWord(segments: readonly ShellSegment[]): Map<string, WordFacts | undefined> {
  const out = new Map<string, WordFacts | undefined>();
  const add = (word: string, facts: WordFacts | undefined): void => {
    out.set(word, out.has(word) ? mergeFacts(out.get(word), facts) : facts);
  };
  for (const segment of segments) {
    segment.words.forEach((word, at) => add(word, segment.wordFacts?.[at]));
    segment.redirects.forEach((word, at) => add(word, segment.redirectFacts?.[at]));
  }
  return out;
}

/** Commands that set the names they're given, as the command runs. */
const SETTERS = new Set(['read', 'mapfile', 'readarray', 'getopts', 'unset', 'let']);
/** Commands that declare a name: with no `=`, it is set to nothing or bound to another name. */
const DECLARERS = new Set(['declare', 'typeset', 'local', 'export', 'readonly']);

/**
 * The names one command sets while it runs, in ways the reader doesn't follow.
 *
 * @param verb - The command's name, past `env`, keywords and the like.
 * @param args - The words after it.
 */
export function namesSetBy(verb: string, args: readonly string[]): string[] {
  const names = (words: readonly string[]) =>
    words.flatMap((word) => /^([A-Za-z_]\w*)(?:\[.*\])?(?:[-+*/%]?=.*)?$/s.exec(word)?.[1] ?? []);
  if (SETTERS.has(verb)) return names(args.filter((arg) => !arg.startsWith('-')));
  if (DECLARERS.has(verb)) {
    const nameref = args.some((arg) => /^-[A-Za-z]*n/.test(arg));
    return names(args.filter((arg) => !arg.startsWith('-') && (nameref || !arg.includes('='))));
  }
  if (verb === 'printf') {
    const at = args.indexOf('-v');
    return at === -1 ? [] : names([args[at + 1] ?? '']);
  }
  if (verb === 'select') return names(args.slice(0, 1));
  return [];
}

/**
 * Whether a command defines its own `cd`, `pushd` or `popd`, which the reader would follow as
 * the shell's.
 *
 * @param command - The command line.
 */
export function redefinesFolderMoves(command: string): boolean {
  return /(?:^|[\s;&|(){}])(?:function\s+(?:cd|pushd|popd)\b|(?:cd|pushd|popd)\s*\(\s*\))/.test(
    command
  );
}

/**
 * A word's facts for the part of it from `by` on: an assignment's value, past `NAME=`.
 *
 * @param facts - The whole word's facts.
 * @param by - Where the part starts.
 */
export function shiftFacts(facts: WordFacts | undefined, by: number): WordFacts | undefined {
  if (!facts) return undefined;
  const literal = (facts.literal ?? []).map((at) => at - by).filter((at) => at >= 0);
  return { ...facts, literal };
}

/** Words a `for` loop may follow in the same command. */
const LOOP_LEADS = new Set(['do', 'then', 'else', 'elif', '{', '!', 'time']);

/**
 * A `for NAME in …` list this command opens, past `do`, `then` and the other words a loop may
 * follow, with whether its values are unclear. A `for NAME` with no `in` walks the arguments.
 *
 * @param segment - One command.
 * @param facts - Every word's parse facts.
 * @param state - The state of a variable name.
 */
export function forList(
  segment: ShellSegment,
  facts: ReadonlyMap<string, WordFacts | undefined>,
  state: (name: string) => NameState,
  outputs?: KnownOutputs
): { name: string; values: string[]; unclear: boolean } | undefined {
  const { words } = segment;
  let at = 0;
  while (LOOP_LEADS.has(words[at] ?? '')) at += 1;
  const name = words[at + 1] ?? '';
  if (words[at] !== 'for' || !/^[A-Za-z_]\w*$/.test(name)) return undefined;
  if (words[at + 2] !== 'in') return { name, values: [], unclear: true };
  const values = words.slice(at + 3);
  // A list cut short by `$(…)`, or with nothing in it, holds what the shell builds as it runs.
  const unclear =
    values.length === 0 ||
    values.some((value, i) => {
      const own = segment.wordFacts?.[at + 3 + i] ?? facts.get(value);
      return own?.cut === true || wordUnclear(value, own, state, outputs) !== undefined;
    });
  return { name, values, unclear };
}

/**
 * Whether a folder move goes somewhere this can't follow: back (`cd -`, `popd`), through the
 * stack (`pushd`, `pushd +1`) or through `CDPATH`.
 *
 * @param verb - The command's name.
 * @param args - The words after it.
 * @param cdpath - Whether `CDPATH` is set.
 */
export function movesUnclearly(verb: string, args: readonly string[], cdpath: boolean): boolean {
  if (verb === 'popd') return true;
  if (verb !== 'cd' && verb !== 'pushd') return false;
  const target = args.find((arg) => arg === '-' || !arg.startsWith('-'));
  if (cdpath || target === '-') return true;
  return verb === 'pushd' && (target === undefined || /^[+-]\d+$/.test(target));
}

/**
 * Which kind of form made a word `unmodelled-form`, by name only, for counting which forms to
 * model next. Never part of a verdict.
 */
export type UnmodelledForm =
  | 'undecoded-quote'
  | 'tilde-form'
  | 'length-or-indirection'
  | 'array-subscript'
  | 'strip-affix'
  | 'replace'
  | 'substring'
  | 'case-change'
  | 'transform'
  | 'unclosed-brace'
  | 'nested-too-deep'
  | 'open-read-write'
  | 'zsh-qualifier'
  | 'zsh-subscript'
  | 'env-split'
  | 'unclosed-bracket'
  | 'link-then-parent'
  | 'other';

/** What follows a `${NAME` that this doesn't model, by the form's name. */
const FORM_AFTER_NAME: Readonly<Record<string, UnmodelledForm>> = {
  '[': 'array-subscript',
  '%': 'strip-affix',
  '#': 'strip-affix',
  '/': 'replace',
  ':': 'substring',
  '^': 'case-change',
  ',': 'case-change',
  '@': 'transform',
};

/**
 * The kind of the first form in a word the reader doesn't model, for a word that is
 * `unmodelled-form`.
 *
 * @param word - The word as parsed.
 * @param facts - What the parse knows about it.
 */
export function unmodelledForm(word: string, facts: WordFacts | undefined): UnmodelledForm {
  if (facts?.undecoded) return 'undecoded-quote';
  if (/^~[^/]/.test(word)) return 'tilde-form';
  const literal = new Set(facts?.literal ?? []);
  for (let at = word.indexOf('${'); at !== -1; at = word.indexOf('${', at + 2)) {
    if (literal.has(at)) continue;
    const open = at + 2;
    if (word[open] === '#' || word[open] === '!') return 'length-or-indirection';
    NAME.lastIndex = open;
    const name = NAME.exec(word)?.[0];
    if (name === undefined) continue;
    const next = word[open + name.length] ?? '';
    if (next === '}') continue;
    const colon = next === ':';
    const op = word[open + name.length + (colon ? 1 : 0)] ?? '';
    if ('-=?+'.includes(op) && op !== '') {
      if (closingBrace(word, open + name.length) === -1) return 'unclosed-brace';
      continue;
    }
    return FORM_AFTER_NAME[next] ?? 'other';
  }
  return word.includes('${') ? 'nested-too-deep' : 'other';
}
