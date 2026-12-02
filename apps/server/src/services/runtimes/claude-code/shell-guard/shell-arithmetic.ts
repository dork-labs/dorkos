/**
 * Arithmetic as bash reads it: where `$((…))`, a `((…))` command and old-style `$[…]` end, and
 * the commands their `$(…)` and backticks run (DOR-3300).
 *
 * Bash finds where arithmetic ends as it finds any matched pair: a `\` escapes the next character,
 * and `'…'`, `$'…'`, `"…"`, backticks and `$(…)` are each skipped whole, so a quoted `))` never ends
 * it. A `${…}` is not a pair. Bash then expands the text as if it were
 * in double quotes, so every `$(…)` and backtick in it runs. Where this can't tell where a command
 * inside ends the way every bash version does (a `case`, a heredoc, a nested backtick, a `$(…)`
 * in single quotes, a `#` after a space, or right after `;&|()` in a command, a `$((` inside that
 * isn't arithmetic), it says the
 * arithmetic is too much to tell, never that it runs nothing.
 *
 * @module services/runtimes/claude-code/shell-guard/shell-arithmetic
 */
import type { ShellSegment } from './shell-words.js';

/** How deep quotes and substitutions nest before arithmetic is too much to tell. */
const MAX_NESTING = 32;

/**
 * The work one parse may spend reading arithmetic, roughly a character read: a run of `((((…`
 * that never closes is read once per `(`, and past this it is too much to tell.
 */
const ARITHMETIC_WORK = 250_000;

/** How deep commands inside arithmetic inside commands are read before that is too much. */
const MAX_COMMAND_DEPTH = 8;

/** What reading arithmetic has left to spend, shared by one parse and the parses inside it. */
interface ArithmeticBudget {
  left: number;
  /** Whether the parse already holds a command marked unreadable. */
  marked?: true;
}

/** Where a parse stands: how many arithmetic commands deep, and what it has left to spend. */
export interface ArithmeticWithin {
  depth: number;
  budget: ArithmeticBudget;
}

/** Where a fresh parse stands. */
export function arithmeticWithin(): ArithmeticWithin {
  return { depth: 0, budget: { left: ARITHMETIC_WORK } };
}

/**
 * Whether arithmetic may open at `at`: a `((` that starts a command, or a `((` or `[` right after
 * a bare `$`. `<((` and `>((` are a subshell inside a process substitution.
 *
 * @param command - The command line.
 * @param at - Where the parse stands, outside quotes.
 * @param after - What came just before.
 * @param after.bare - The parse's last run of bare `$` (not quoted, not escaped): where it ends,
 *   past any line continuation, and how long it is. `$$` is the shell's id, so only an odd run
 *   ends in one that expands.
 * @param after.inWord - Whether a word is under way.
 */
export function opensArithmetic(
  command: string,
  at: number,
  after: { bare: { end: number; run: number }; inWord: boolean }
): boolean {
  const dollar = after.bare.end === at - 1 && after.bare.run % 2 === 1;
  if (command[at] === '[') return dollar;
  if (command[at] !== '(') return false;
  return dollar || (!after.inWord && !/[<>]/.test(command[at - 1] ?? ''));
}

/** Past any line continuations at `at`: bash takes `\` and a line break out before it reads. */
function pastJoins(text: string, at: number): number {
  let next = at;
  while (text.startsWith('\\\n', next)) next += 2;
  return next;
}

/**
 * Read the arithmetic that opens at `at`, for a parse: the commands it runs go into the parse's
 * commands, ahead of the one it sits in, as the shell runs them first. Arithmetic too much to tell
 * adds a command marked unreadable, and the parse reads on as if it weren't arithmetic.
 *
 * @param command - The command line.
 * @param at - The first `(` of `((`, or the `[` of `$[`.
 * @param parse - Where the parse stands, the commands it found so far, and the parse itself.
 * @param parse.within - Where the parse stands.
 * @param parse.into - The commands it found so far.
 * @param parse.read - The parse, for each command inside.
 * @returns Just past the arithmetic's close, or `-1` when it isn't arithmetic.
 */
export function arithmeticAt(
  command: string,
  at: number,
  parse: {
    within: ArithmeticWithin;
    into: ShellSegment[];
    read: (text: string, within: ArithmeticWithin) => ShellSegment[];
  }
): number {
  const { within, into, read } = parse;
  const sum = readArithmetic(command, at, within.budget);
  const deep = typeof sum === 'object' && sum.commands.length > 0;
  const tooMuch = sum === 'too much' || (deep && within.depth >= MAX_COMMAND_DEPTH);
  if (tooMuch && !within.budget.marked) {
    within.budget.marked = true;
    into.push({ words: [], redirects: [''], scripts: [], unreadable: true });
  }
  if (typeof sum !== 'object') return -1;
  if (within.depth < MAX_COMMAND_DEPTH) {
    const inner = { ...within, depth: within.depth + 1 };
    for (const text of sum.commands) into.push(...read(text, inner));
  }
  return sum.end;
}

/** One arithmetic form. */
interface Arithmetic {
  /** Just past its close. */
  end: number;
  /** The text of each command its `$(…)` and backticks run, outermost only. */
  commands: string[];
}

/** Arithmetic this can't read the way every bash does. */
class TooMuch extends Error {}

/** What one read shares: its budget, and how deep it is. */
interface Scan {
  budget: ArithmeticBudget;
  depth: number;
}

/**
 * The arithmetic that opens at `open`: where it ends and what it runs; `undefined` when it isn't
 * arithmetic (`$( (a) )` is a command in a subshell) or never closes; `'too much'` when either
 * can't be told.
 */
function readArithmetic(
  command: string,
  open: number,
  budget: ArithmeticBudget
): Arithmetic | 'too much' | undefined {
  const square = command[open] === '[';
  const second = pastJoins(command, open + 1);
  if (!square && command[second] !== '(') return undefined;
  const commands: string[] = [];
  try {
    const scan = { budget, depth: 0 };
    const from = square ? open + 1 : second + 1;
    const close = pairEnd(command, from, square ? ']' : ')', commands, false, scan);
    if (close === -1) return undefined;
    if (square) return { end: close + 1, commands };
    // Bash reads `((a) )` as a subshell in a subshell, and so `)\` with a line break and `)`.
    return command[close + 1] === ')' ? { end: close + 2, commands } : undefined;
  } catch (error) {
    if (error instanceof TooMuch) return 'too much';
    throw error;
  }
}

/** Spend one step of the budget. */
function spend(scan: Scan): void {
  scan.budget.left -= 1;
  if (scan.budget.left < 0) throw new TooMuch();
}

/**
 * Where the pair whose text starts at `from` closes with `close`, counting the opens inside it,
 * or `-1` when it never does.
 *
 * @param into - Where the commands found go; none inside a command, whose own parse finds them.
 * @param inCommand - Whether the text is a `$(…)`'s commands, rather than arithmetic.
 */
function pairEnd(
  text: string,
  from: number,
  close: ')' | ']',
  into: string[] | undefined,
  inCommand: boolean,
  scan: Scan
): number {
  if (scan.depth > MAX_NESTING) throw new TooMuch();
  const deeper = { ...scan, depth: scan.depth + 1 };
  const open = close === ')' ? '(' : '[';
  let depth = 0;
  for (let at = from; at < text.length; at += 1) {
    spend(scan);
    const char = text[at]!;
    let end = at;
    if (char === '\\') end = at + 1;
    else if (`'"\``.includes(char) || (char === '$' && text[at + 1] === "'")) {
      end = quotedEnd(text, at, into, inCommand, deeper);
    } else if (char === '$' && text[at + 1] === '(') end = substitutionEnd(text, at, into, deeper);
    else if (!inCommand && char === '#' && /\s/.test(text[at - 1]!)) {
      // Bash 3.2 reads a `#` after a space in `$((` as a comment while it looks for the end, and
      // bash 5 doesn't.
      throw new TooMuch();
    } else if (inCommand && /^<<[^<]/.test(text.slice(at, at + 3)) && text[at - 1] !== '<') {
      // A heredoc's body may hold a `)`, and bash versions disagree on reading it here.
      throw new TooMuch();
    } else if (inCommand && (at === from || /[\s;&|()]/.test(text[at - 1]!))) {
      // Bash 5 reads a `case` in a `$(…)` whole, and older bash doesn't.
      if (/^case\s/.test(text.slice(at, at + 5))) throw new TooMuch();
      // A `#` at the start or after a space starts a comment in every bash. After `;&|(` bash
      // versions disagree, and after a `$(…)`'s `)` it is part of the word.
      if (char === '#' && (at === from || /\s/.test(text[at - 1]!))) end = text.indexOf('\n', at);
      else if (char === '#') throw new TooMuch();
    }
    if (end === -1) return -1;
    if (end === at && char === open) depth += 1;
    else if (end === at && char === close) {
      if (depth === 0) return at;
      depth -= 1;
    }
    at = end;
  }
  return -1;
}

/** Where the quote, backtick or `$'…'` at `at` closes, or `-1`. */
function quotedEnd(
  text: string,
  at: number,
  into: string[] | undefined,
  inCommand: boolean,
  scan: Scan
): number {
  if (scan.depth > MAX_NESTING) throw new TooMuch();
  const char = text[at];
  if (char === '"') {
    for (let next = at + 1; next < text.length; next += 1) {
      spend(scan);
      let end = next;
      if (text[next] === '\\') end = next + 1;
      else if (text[next] === '"') return next;
      else if (text[next] === '`') end = quotedEnd(text, next, into, inCommand, scan);
      else if (text.startsWith('$(', next)) end = substitutionEnd(text, next, into, scan);
      if (end === -1) return -1;
      next = end;
    }
    return -1;
  }
  if (char === '`') {
    for (let next = at + 1; next < text.length; next += 1) {
      spend(scan);
      if (text[next] === '\\') {
        // `\`` nests one, and `\$` expands: bash reads both otherwise than a plain parse would.
        if (text[next + 1] === '`' || text[next + 1] === '$') throw new TooMuch();
        next += 1;
      } else if (text[next] === '`') {
        into?.push(text.slice(at + 1, next));
        return next;
      }
    }
    return -1;
  }
  const decoded = char === '$';
  let next = at + (decoded ? 2 : 1);
  for (; next < text.length && text[next] !== "'"; next += 1) {
    spend(scan);
    if (decoded && text[next] === '\\') next += 1;
  }
  if (next >= text.length) return -1;
  // In arithmetic, quotes don't stop a `$(…)` or backtick from running, and where it ends then
  // isn't plain.
  if (!inCommand && /\$\(|`/.test(text.slice(at, next))) throw new TooMuch();
  return next;
}

/** Where the `$(…)` or `$((…))` whose `$` is at `at` closes, at its last `)`, or `-1`. */
function substitutionEnd(text: string, at: number, into: string[] | undefined, scan: Scan): number {
  if (text[at + 2] === '(') {
    // `$((` is arithmetic when it closes with `))`. Otherwise bash reads `$( (…) )`, and reading
    // it again that way would double the work at each one nested: too much to tell.
    const found: string[] = [];
    const end = pairEnd(text, at + 3, ')', found, false, scan);
    if (end === -1 || text[end + 1] !== ')') throw new TooMuch();
    into?.push(...found);
    return end + 1;
  }
  const end = pairEnd(text, at + 2, ')', undefined, true, scan);
  if (end !== -1) into?.push(text.slice(at + 2, end));
  return end;
}
