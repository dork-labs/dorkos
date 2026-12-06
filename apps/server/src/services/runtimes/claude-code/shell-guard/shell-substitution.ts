/**
 * Command substitutions in double quotes and in heredoc bodies, read the way bash runs them
 * (DOR-3300): where each `$(…)` and backtick ends, and the commands inside it.
 *
 * Bash 5 and zsh find where a `$(…)` ends by reading the commands inside it, heredocs and
 * comments included. Bash 3.2, macOS's `/bin/bash`, counts parentheses past quotes instead, so a
 * `)` in a heredoc body, or a quote opened by an apostrophe, can move where it ends. Where the two
 * differ, both are read: the parse reads the whole text again the way bash 3.2 does. Where this
 * can't tell (a nested backtick, a `$((…) …)`, or too much work), it is too much to tell, never
 * that it runs nothing.
 *
 * @module services/runtimes/claude-code/shell-guard/shell-substitution
 */
import type { ArithmeticWithin } from './shell-arithmetic.js';
import { heredocAt, readBodies, type Heredoc } from './shell-expansion.js';

/** Text this can't read the way every bash does. */
export class TooMuch extends Error {}

/** The one {@link TooMuch} thrown: a fresh one would capture a stack each time, which adds up. */
const TOO_MUCH = new TooMuch();

/** Stop reading: what is left is too much to tell. */
export function tooMuch(): never {
  throw TOO_MUCH;
}

/** What reading substitutions has left to spend, shared by one parse and the parses inside it. */
export interface SubstitutionBudget {
  left: number;
}

/**
 * The work one parse may spend finding where substitutions end, roughly a character read. Each
 * `$(…)` is read once each way, and once more by the parse of its commands for each one nested.
 */
export const SUBSTITUTION_WORK = 1_000_000;

/** How deep substitutions and quotes nest before it is too much to tell. */
const MAX_NESTING = 16;

/** Spend `cost` of the budget. */
export function spend(budget: SubstitutionBudget, cost = 1): void {
  budget.left -= cost;
  if (budget.left < 0) tooMuch();
}

/** A word as a command's first, read where it starts. */
const COMMAND_WORD = /[^\s;&|()<>]+/y;

/** Words after which the next word is still a command's first. */
export const BEFORE_COMMAND: ReadonlySet<string> = new Set([
  '{',
  '!',
  'if',
  'then',
  'elif',
  'else',
  'while',
  'until',
  'do',
  'time',
]);

/** Where the single quote, or `$'…'`, at `at` closes, or `-1`. */
function singleEnd(text: string, at: number): number {
  if (text[at] === "'") return text.indexOf("'", at + 1);
  for (let next = at + 2; next < text.length; next += 1) {
    if (text[next] === '\\') next += 1;
    else if (text[next] === "'") return next;
  }
  return -1;
}

/** Where the backtick at `at` closes, or `-1`. A nested one is too much to tell. */
function backtickEnd(text: string, at: number, budget: SubstitutionBudget): number {
  for (let next = at + 1; next < text.length; next += 1) {
    spend(budget);
    if (text[next] === '\\') {
      if (text[next + 1] === '`') tooMuch();
      next += 1;
    } else if (text[next] === '`') return next;
  }
  return -1;
}

/** One way of finding where a `$(…)` whose commands start at `from` closes: its last `)`, or `-1`. */
type EndOf = (
  text: string,
  from: number,
  budget: SubstitutionBudget,
  depth: number,
  first?: '(' | '(('
) => number;

/** Where the double quote at `at` closes, reading the substitutions inside it with `endOf`. */
function doubleEnd(
  text: string,
  at: number,
  budget: SubstitutionBudget,
  depth: number,
  endOf: EndOf
): number {
  for (let next = at + 1; next < text.length; next += 1) {
    spend(budget);
    const char = text[next];
    if (char === '\\') next += 1;
    else if (char === '"') return next;
    else if (char === '`') next = backtickEnd(text, next, budget);
    else if (char === '$' && text[next + 1] === '(') {
      const arithmetic = text[next + 2] === '(';
      next = endOf(text, next + (arithmetic ? 3 : 2), budget, depth + 1, arithmetic ? '((' : '(');
    }
    if (next === -1) return -1;
  }
  return -1;
}

/**
 * Where a `$(…)` closes as bash 5 and zsh read it: they read the commands inside, so a heredoc
 * body and a comment are skipped whole, and a `case` pattern's `)` closes nothing. `((` opens
 * arithmetic, whose `<<` is a shift.
 */
function modernEnd(
  text: string,
  from: number,
  budget: SubstitutionBudget,
  depth: number,
  first: '(' | '((' = '('
): number {
  if (depth > MAX_NESTING) tooMuch();
  // Each level costs more than the last: a deep run of `$(` read from each of its opens would
  // otherwise be read once per open.
  spend(budget, depth * 8);
  // A `case` goes from its head to its patterns (after `in` or `;;`) to a pattern's commands.
  const opens: ('(' | '((' | 'case-head' | 'case-patterns' | 'case-body')[] = [first];
  const heredocs: Heredoc[] = [];
  let wordStart = true;
  // Whether the next word is a command's first, where `case` is a keyword.
  let commandStart = true;
  let at = from;
  while (at < text.length) {
    spend(budget);
    const char = text[at]!;
    const startsWord = wordStart;
    wordStart = false;
    const top = opens.at(-1)!;
    const inCase = top === 'case-head' || top === 'case-patterns';
    if (startsWord && (commandStart || inCase) && !/[\s;&|()<>#]/.test(char)) {
      COMMAND_WORD.lastIndex = at;
      const word = COMMAND_WORD.exec(text)?.[0] ?? '';
      if (top === 'case-head' && word === 'in') opens[opens.length - 1] = 'case-patterns';
      else if (top === 'case-patterns' && word === 'esac') opens.pop();
      else if (!inCase && word === 'case') opens.push('case-head');
      else if (!inCase && word === 'esac' && top === 'case-body') opens.pop();
      commandStart = !inCase && BEFORE_COMMAND.has(word);
    }
    let next = at + 1;
    if (char === '\\') {
      next = at + 2;
    } else if (char === '\n') {
      wordStart = true;
      commandStart = true;
      if (heredocs.length > 0) {
        next = readBodies(text, at + 1, heredocs.splice(0)).next;
        spend(budget, next - at);
      }
    } else if (char === "'" || (char === '$' && text[at + 1] === "'")) {
      next = singleEnd(text, at) + 1;
    } else if (char === '"') {
      next = doubleEnd(text, at, budget, depth, modernEnd) + 1;
    } else if (char === '`') {
      next = backtickEnd(text, at, budget) + 1;
    } else if (char === '$' && text[at + 1] === '(') {
      const arithmetic = text[at + 2] === '(';
      const from = at + (arithmetic ? 3 : 2);
      next = modernEnd(text, from, budget, depth + 1, arithmetic ? '((' : '(') + 1;
    } else if (char === '#' && startsWord) {
      next = text.indexOf('\n', at);
      if (next === -1) return -1;
    } else if (top === 'case-patterns' && (char === '(' || char === '|')) {
      // Pattern syntax.
      wordStart = true;
    } else if (char === '(') {
      const arithmetic = startsWord && text[at + 1] === '(';
      opens.push(arithmetic ? '((' : '(');
      next = at + (arithmetic ? 2 : 1);
      wordStart = true;
      commandStart = !arithmetic;
    } else if (char === ')' && top === 'case-patterns') {
      // A pattern's end: its commands follow.
      opens[opens.length - 1] = 'case-body';
      wordStart = true;
      commandStart = true;
    } else if (char === ')' && top.startsWith('case')) {
      // A `)` that closes nothing a `case` holds: bash versions read it differently.
      tooMuch();
    } else if (char === ')') {
      const open = opens.pop()!;
      // `$((…) …)` is a subshell in a `$(…)`: bash reads it that way only after trying arithmetic.
      if (open === '((' && text[at + 1] !== ')') tooMuch();
      if (opens.length === 0) return open === '((' ? at + 1 : at;
      next = at + (open === '((' ? 2 : 1);
      wordStart = open === '(';
    } else if (text.startsWith('<<<', at)) {
      // A here-string's word is text, and it never opens a heredoc.
      next = at + 3;
      wordStart = true;
    } else if (text.startsWith('<<', at) && !opens.includes('((')) {
      const heredoc = heredocAt(text, at);
      if (heredoc) heredocs.push(heredoc);
      next = heredoc?.end ?? at + 2;
    } else {
      wordStart = /[\s;&|<>]/.test(char);
      if (/[;&|]/.test(char)) commandStart = true;
      // `;;`, `;&` and `;|` end a pattern's commands.
      if (char === ';' && top === 'case-body' && /[;&|]/.test(text[at + 1] ?? '')) {
        opens[opens.length - 1] = 'case-patterns';
        next = at + 2;
      }
    }
    if (next === 0) return -1;
    at = next;
  }
  return -1;
}

/**
 * Where a `$(…)` closes as bash 3.2 reads it: parentheses counted past quotes, escapes, backticks
 * and a `#` comment after a space, with no heredocs.
 *
 * @param text - The text it sits in.
 * @param from - Where its commands start, just past `$(`.
 * @param budget - What reading it may spend.
 * @param depth - How deep it sits in others; `0` for one read on its own.
 * @param first - `((` for `$((`, whose own `)` comes too.
 * @returns Its last `)`, or `-1` when it never closes.
 * @throws {TooMuch} When reading it costs too much.
 */
export function olderEnd(
  text: string,
  from: number,
  budget: SubstitutionBudget,
  depth: number,
  first: '(' | '((' = '('
): number {
  if (depth > MAX_NESTING) tooMuch();
  spend(budget, depth * 8);
  let opens = first === '((' ? 1 : 0;
  for (let at = from; at < text.length; at += 1) {
    spend(budget);
    const char = text[at]!;
    if (char === '\\') at += 1;
    else if (char === "'") at = singleEnd(text, at);
    else if (char === '"') at = doubleEnd(text, at, budget, depth, olderEnd);
    else if (char === '`') at = backtickEnd(text, at, budget);
    else if (char === '$' && text[at + 1] === '(') at = olderEnd(text, at + 2, budget, depth + 1);
    else if (char === '#' && (at === from || /\s/.test(text[at - 1]!))) {
      const newline = text.indexOf('\n', at);
      at = newline === -1 ? -1 : newline - 1;
    } else if (char === '(') opens += 1;
    else if (char === ')') {
      if (opens === 0) return at;
      opens -= 1;
    }
    if (at === -1) return -1;
  }
  return -1;
}

/** A `$(…)` as bash reads it. */
export interface SubstitutionRead {
  /** Just past its close; the text's end when it never closes. */
  end: number;
  /** The commands it runs. */
  run: string;
  /** Where bash 3.2 closes it instead, when that differs. */
  older?: number;
}

/**
 * Read the `$(…)` whose `$` is at `dollar`. One that never closes runs nothing in bash 5; what
 * follows is read as its commands all the same, as reading more only asks more.
 *
 * @param text - The text it sits in.
 * @param dollar - Where its `$` is.
 * @param budget - What reading it may spend.
 * @throws {TooMuch} When where it ends can't be told.
 */
export function readSubstitution(
  text: string,
  dollar: number,
  budget: SubstitutionBudget
): SubstitutionRead {
  const from = dollar + 2;
  const modern = modernEnd(text, from, budget, 0);
  const older = olderEnd(text, from, budget, 0);
  const differs = older !== -1 && older !== modern ? { older } : {};
  if (modern === -1) return { end: text.length, run: text.slice(from), ...differs };
  return { end: modern + 1, run: text.slice(from, modern), ...differs };
}

/** How deep substitutions are read inside each other before that is too much to tell. */
export const MAX_SUBSTITUTION_DEPTH = 8;

/** What reading an expansion needs from the parse it sits in. */
export interface ExpansionParse {
  budget: SubstitutionBudget;
  /** Where the text sits: in double quotes, or in a heredoc body that expands. */
  place: 'quotes' | 'heredoc';
  /** Read the commands a substitution runs. */
  run: (commands: string) => void;
  /** Read the arithmetic whose first `(`, or `[`, is at `at`: just past it, or `-1`. */
  arithmetic: (at: number) => number;
  /** Read the text again the way bash 3.2 does: a `$(…)` here ends somewhere else in it. */
  again: () => void;
  /** Whether this is bash 3.2's reading, where every `$(…)` ends where bash 3.2 ends it. */
  older?: boolean;
}

/** A backtick's commands as the shell runs them: `\$`, `` \` `` and `\\` lose their `\`. */
function unescaped(text: string, place: ExpansionParse['place']): string {
  return text.replace(place === 'quotes' ? /\\([$`\\"])/g : /\\([$`\\])/g, '$1');
}

/**
 * Read the expansion at `at`, in double quotes or a heredoc body: a `$(…)`, a backtick or
 * arithmetic, whose commands go to `parse.run`.
 *
 * @param text - The text it sits in.
 * @param at - Where the parse stands, at a `$` or backtick that no `\` kept literal.
 * @param parse - The parse it sits in.
 * @returns Just past it, or `-1` when none starts there.
 * @throws {TooMuch} When where it ends can't be told.
 */
export function expansionAt(text: string, at: number, parse: ExpansionParse): number {
  if (text[at] === '`') {
    const close = backtickEnd(text, at, parse.budget);
    const end = close === -1 ? text.length : close;
    parse.run(unescaped(text.slice(at + 1, end), parse.place));
    return Math.min(end + 1, text.length);
  }
  if (text[at] !== '$') return -1;
  if (text[at + 1] === '[' || text.startsWith('((', at + 1)) {
    const end = parse.arithmetic(at + 1);
    if (end !== -1 || text[at + 1] === '[') return end;
  }
  if (text[at + 1] !== '(') return -1;
  if (parse.older) {
    const close = olderEnd(text, at + 2, parse.budget, 0);
    const end = close === -1 ? text.length : close;
    parse.run(text.slice(at + 2, end));
    return Math.min(end + 1, text.length);
  }
  const read = readSubstitution(text, at, parse.budget);
  parse.run(read.run);
  if (read.older !== undefined) parse.again();
  return read.end;
}

/**
 * Read what a heredoc body whose delimiter isn't quoted runs: bash expands it as it would text in
 * double quotes, where a `"` is only a character.
 *
 * @param body - The body.
 * @param parse - The parse the heredoc sits in.
 * @throws {TooMuch} When where an expansion ends can't be told.
 */
export function bodyExpansions(body: string, parse: Omit<ExpansionParse, 'place' | 'again'>): void {
  // Where a `$(…)` ends differently in bash 3.2, the body is read again the way bash 3.2 reads it.
  let differs = false;
  const read = (older: boolean): void => {
    const again = (): void => {
      differs = true;
    };
    const within = { ...parse, place: 'heredoc' as const, again, older };
    for (let at = 0; at < body.length;) {
      if (body[at] === '\\') at += 2;
      else if (body.startsWith('$$', at)) at += 2;
      else {
        const end = expansionAt(body, at, within);
        at = end === -1 ? at + 1 : end;
      }
    }
  };
  read(parse.older === true);
  if (!differs) return;
  spend(parse.budget, body.length);
  read(true);
}

/**
 * What every parse of one command shares, the commands it runs through other shells included:
 * what reading it may still spend, and the numbers its subshells are told apart by.
 */
export interface ParseShared {
  ids: number;
  budget: SubstitutionBudget;
  within: ArithmeticWithin;
}

/** Where a parse sits: the subshells around it, and what every parse of one command shares. */
export interface ParsePlace {
  scope: number[];
  shared: ParseShared;
  /** Bash 3.2's reading, where every `$(…)` ends where bash 3.2 ends it. */
  older?: true;
}

/** A `$(…)` with no parentheses inside, or a backtick, read where it starts. */
export const PLAIN_SUBSTITUTION = /\$\(([^()]*)\)|`([^`]*)`/y;

/** How many subshells deep a command is read before that is too much to tell. */
export const MAX_SCOPE_DEPTH = 64;

/** A `(`, backtick or `case` the parse is inside. */
export interface Opened {
  id: number;
  /** A `$(…)` or backtick, whose output joins the word around it. */
  substitution?: true;
  /** A `case`, whose patterns end in a `)` that closes nothing. */
  isCase?: true;
  /** An array's `(` (`arr=(…)`): its words are no commands, and a `<<` there opens nothing. */
  array?: true;
  /** For a `$(…)`, backtick or `<(…)` outside quotes: the command and word it sits in. */
  resume?: Held;
  /** In a `case`: before its `in`. */
  head?: boolean;
  /** In a `case`: where patterns go, after `in` or `;;`; only `esac` is a keyword there. */
  patterns?: boolean;
  /** How many `${` were open when it opened: a `(` or `)` inside a newer one is its text. */
  params: number;
}

/**
 * Stands in a word for the output of a `$(…)` or backtick outside quotes, which the shell puts
 * there when the command runs. A word holding it names a place this can't tell. Its own character
 * (`\uE000` and `\uE001` stand in for others), and one a command's text never holds: the check
 * refuses one that does.
 */
export const FILLED = '\uE002';

/** The command, and the word in it, a `$(…)`, backtick or `<(…)` outside quotes sits in. */
export interface Held {
  segment: ShellSegment;
  word: string;
  facts: WordFacts;
  nextIsRedirect: boolean;
  /** A quote or `\` already went into the word. */
  quoted?: true;
  /** A `$(…)` or backtick, whose output fills the word; a `<(…)` names a pipe. */
  fill?: true;
}

/** One command in a chain or pipeline. */
export interface ShellSegment {
  /** Its words with quotes removed. */
  words: string[];
  /** The words right after a `>`. */
  redirects: string[];
  /** Its heredoc bodies, which only mean something to a program that runs them. */
  scripts: string[];
  /** The command whose output is its input (`a | b`, `a |& b`), when it has one. */
  pipedFrom?: ShellSegment;
  /** What the parse knows about each of {@link words} beyond its text, by index. */
  wordFacts?: (WordFacts | undefined)[];
  /** What the parse knows about each of {@link redirects} beyond its text, by index. */
  redirectFacts?: (WordFacts | undefined)[];
  /** Part of the command is too much to tell, so nothing about it can be trusted. */
  unreadable?: true;
  /** The subshells it runs in, outermost first, each by a number of its own: a `cd` ends with one. */
  scope?: number[];
  /** It runs in the background (`a &`). */
  background?: true;
  /**
   * In bash 3.2's second reading of a text: how many scopes deep that text sits. Its reading starts
   * from where the text starts, not from where the first reading had got to.
   */
  restart?: number;
}

/**
 * What a word's text alone doesn't say: which of its `$` and backticks the shell leaves as they
 * are, and whether the shell would build part of it some way this parse doesn't follow.
 */
export interface WordFacts {
  /** Where a `$` or backtick sits that quotes or an escape kept literal. */
  literal?: number[];
  /** A `$(…)` or backtick outside quotes ended the word early: the shell's word goes on. */
  cut?: true;
  /** It holds `$'…'` with an escape, or `$"…"`, which this parse doesn't decode. */
  undecoded?: true;
  /**
   * The text of a zsh glob qualifier, `*(…)`, that followed the word outside quotes. Bash reads
   * that `(` as a syntax error; zsh as a filter on the glob's matches.
   */
  qualifier?: string;
}

/** A command with nothing read into it yet. */
export function freshSegment(): ShellSegment {
  return { words: [], redirects: [], scripts: [], wordFacts: [], redirectFacts: [] };
}

/**
 * Add one command marked unreadable to a parse, once per parse: part of it is too much to tell.
 *
 * @param budget - What the parse shares, which notes that it holds one.
 * @param segments - The parse's commands.
 */
export function markTooMuch(budget: ArithmeticWithin['budget'], segments: ShellSegment[]): void {
  if (budget.marked) return;
  budget.marked = true;
  segments.push({ words: [], redirects: [''], scripts: [], unreadable: true });
}
