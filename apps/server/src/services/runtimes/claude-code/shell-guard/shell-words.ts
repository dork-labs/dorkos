/**
 * Read a shell command line well enough to say which paths it names (DOR-3300).
 *
 * **This is a string check, so it is a mitigation, not a boundary.** It takes in `~`, `$HOME`,
 * simple assignments, quotes, escapes, braces and heredocs, but it runs nothing. A word it can't
 * read exactly is marked so (`WordFacts`, `word-exactness.ts`), and the guard refuses a write to
 * one. A path a script file or an interpreter builds while it runs still gets past it. The real
 * boundary is agents running as a separate OS user (DOR-3053).
 *
 * @module services/runtimes/claude-code/shell-guard/shell-words
 */
import {
  arithmeticAt,
  arithmeticWithin,
  opensArithmetic,
  type ArithmeticWithin,
} from './shell-arithmetic.js';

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

/**
 * The `date` formats whose output can't steer a path: one `+FMT` of these codes and `-_:` only,
 * at least one code, no flags, widths or `E`/`O` forms. Their output is digits, `:`, `+` and `-`,
 * never empty, never a `/`, a `.`, a space or a letter.
 */
const DATE_FORMAT = String.raw`(?<quote>['"]?)\+(?=[^'"\s)]*%)(?:%[YCyGgmdjHMSsuwUWVFTRz%]|[-_:])+\k<quote>`;

/**
 * A `$(…)` whose output this reads without running it: `date` with a {@link DATE_FORMAT}, or
 * `mktemp`/`mktemp -d` with no template, which names a new file in the temp folder. Whether the
 * command shadows either is the reader's to judge (`word-exactness.ts`).
 */
export const KNOWN_OUTPUT = new RegExp(
  String.raw`\$\((?:(?<mktemp>mktemp(?: -d)?)|(?:/bin/)?date ${DATE_FORMAT})\)`,
  'y'
);

/**
 * Put stand-ins for every {@link KNOWN_OUTPUT} in a word: a digit for `date`, and a file in the
 * temp folder for `mktemp`, so the path it names lands where the real one does.
 *
 * @param word - A word.
 * @param tempFolder - The temp folder `mktemp` uses.
 */
export function withKnownOutputs(word: string, tempFolder: string): string {
  if (!word.includes('$(')) return word;
  const every = new RegExp(KNOWN_OUTPUT.source, 'g');
  return word.replace(every, (...found: unknown[]) => {
    const groups = found.at(-1) as { mktemp?: string };
    return groups.mktemp ? `${tempFolder.replace(/\/+$/, '')}/tmp.XXXXXXXXXX` : '0';
  });
}

/** The most brace alternatives one word opens into before it counts as too much to check. */
const MAX_BRACE_RESULTS = 256;
/** A word this long, with no spaces, opening braces, counts as too much to check. */
const MAX_BRACE_WORD = 1_024;
/** The most variables may add to one word or one assigned value before it counts as too much. */
const MAX_VARIABLE_GROWTH = 64 * 1_024;
/** The longest path any platform here opens (Linux); a longer piece names nothing that exists. */
export const MAX_PATH_PIECE = 4_096;

/**
 * Split a command line into its commands. Never throws: an unclosed quote just ends the word.
 *
 * @param command - The command line.
 */
export function parseShell(command: string): ShellSegment[] {
  return parseWithin(command, arithmeticWithin());
}

/** {@link parseShell}, for a command that may sit inside arithmetic. */
function parseWithin(command: string, within: ArithmeticWithin): ShellSegment[] {
  const segments: ShellSegment[] = [];
  const fresh = (): ShellSegment => ({
    words: [],
    redirects: [],
    scripts: [],
    wordFacts: [],
    redirectFacts: [],
  });
  let current: ShellSegment = fresh();
  let word = '';
  let facts: WordFacts = {};
  /** Note that the character about to join the word stays as written, if it's a `$` or backtick. */
  const keepLiteral = (char: string | undefined): void => {
    if (char === '$' || char === '`') (facts.literal ??= []).push(word.length);
  };
  let inWord = false;
  let inBackticks = false;
  let nextIsRedirect = false;
  const heredocs: string[] = [];
  // The last run of bare `$`, outside quotes and escapes: only an odd run ends in one that expands.
  let bare = { end: -2, run: 0 };
  // Where in the word the last `$` the shell expands was put, so `"$TMPDIR"page.html` keeps its
  // variable's name apart from the text after it: the word becomes `${TMPDIR}page.html`.
  let dollarAt = -1;
  const keepNameApart = (next: string | undefined): void => {
    if (dollarAt === -1 || !/\w/.test(next ?? '')) return;
    const name = /^\$([A-Za-z_]\w*)$/.exec(word.slice(dollarAt))?.[1];
    if (name !== undefined) word = `${word.slice(0, dollarAt)}\${${name}}`;
    dollarAt = -1;
  };

  const endWord = (): void => {
    if (inWord) {
      const known = Object.keys(facts).length > 0 ? facts : undefined;
      if (nextIsRedirect) {
        current.redirects.push(word);
        current.redirectFacts!.push(known);
      } else {
        current.words.push(word);
        current.wordFacts!.push(known);
      }
      nextIsRedirect = false;
    }
    word = '';
    facts = {};
    inWord = false;
    dollarAt = -1;
  };
  // What a `|` at `i` pipes from: the command before it, or, after a `)` or a backtick that
  // closes a group or a `$(…)`, a command that cannot be read here.
  const feeder = (): ShellSegment | undefined =>
    /[)`]\s*$/.test(command.slice(Math.max(0, i - 64), i))
      ? { words: [')'], redirects: [], scripts: [] }
      : segments.at(-1);
  const endSegment = (piped = false): void => {
    endWord();
    nextIsRedirect = false;
    const empty = current.words.length === 0 && current.redirects.length === 0;
    if (!empty) segments.push(current);
    // A line break after `|`, or the `&` of `|&`, leaves the pipe open: the next command still
    // reads its output.
    const from = piped ? feeder() : empty ? current.pipedFrom : undefined;
    current = { ...fresh(), ...(from ? { pipedFrom: from } : {}) };
  };

  let i = 0;
  while (i < command.length) {
    const char = command[i]!;
    // `$((…))`, a `((…))` command and `$[…]` are arithmetic: one word, and a `<<` in them is a
    // shift, not a heredoc. The commands it runs are read on their own (`shell-arithmetic.ts`).
    const sum = opensArithmetic(command, i, { bare, inWord })
      ? arithmeticAt(command, i, { within, into: segments, read: parseWithin })
      : -1;
    if (sum !== -1) {
      word += command.slice(i, sum);
      inWord = true;
      i = sum;
    } else if (char === '\\' && command[i + 1] === '\n') {
      // A line continuation: the command carries on, as if the break weren't there.
      if (bare.end === i - 1) bare = { ...bare, end: i + 1 };
      i += 2;
    } else if (char === '\\') {
      keepNameApart(command[i + 1]);
      keepLiteral(command[i + 1]);
      word += command[i + 1] ?? '';
      inWord = true;
      i += 2;
    } else if (char === '$' && command[i + 1] === "'") {
      // `$'it\'s'` has its own quoting: read as plain quotes, its `\'` ends the word early, and all
      // that follows looks quoted. Its other escapes aren't decoded: a path spelled in them is the
      // stated limit.
      keepNameApart(command[i + 2]);
      i += 2;
      while (i < command.length && command[i] !== "'") {
        if (command[i] === '\\') {
          facts.undecoded = true;
          i += 1;
        }
        keepLiteral(command[i]);
        word += command[i] ?? '';
        i += 1;
      }
      inWord = true;
      i += 1;
    } else if (char === "'") {
      keepNameApart(command[i + 1]);
      const close = command.indexOf(char, i + 1);
      const end = close === -1 ? command.length : close;
      const text = command.slice(i + 1, end);
      for (const match of text.matchAll(/[$`]/g)) {
        (facts.literal ??= []).push(word.length + match.index);
      }
      word += text;
      inWord = true;
      i = end + 1;
    } else if (char === '"') {
      keepNameApart(command[i + 1]);
      inWord = true;
      i += 1;
      while (i < command.length && command[i] !== '"') {
        // Inside double quotes a backslash only escapes these, so `\"` never ends the word.
        if (command[i] === '\\' && '"\\$`'.includes(command[i + 1] ?? '')) {
          i += 1;
          keepLiteral(command[i]);
        } else if (command[i] === '$') dollarAt = word.length;
        word += command[i] ?? '';
        i += 1;
      }
      i += 1;
      keepNameApart(firstAdded(command, i));
    } else if (char === '#' && !inWord) {
      const newline = command.indexOf('\n', i);
      i = newline === -1 ? command.length : newline;
    } else if (command.startsWith('<<', i) && command[i + 2] !== '<') {
      endWord();
      // A delimiter starts with a letter: `$((1<<2))` is arithmetic, and would swallow the rest.
      const match = /^<<-?\s*\\?(['"]?)([A-Za-z_][\w.-]*)\1/.exec(command.slice(i));
      if (match) {
        heredocs.push(match[2]!);
        i += match[0].length;
      } else {
        i += 2;
      }
    } else if (char === '\n') {
      if (heredocs.length > 0) {
        let at = i + 1;
        for (const delimiter of heredocs.splice(0)) {
          // Line by line from here, never the whole rest per delimiter: 42,000 heredocs that all
          // close took 7 s when each one split what was left.
          let line = at;
          let bodyEnd = command.length;
          let next = command.length;
          while (line <= command.length) {
            const newline = command.indexOf('\n', line);
            const end = newline === -1 ? command.length : newline;
            if (command.slice(line, end).trim() === delimiter) {
              bodyEnd = Math.max(at, line - 1);
              next = newline === -1 ? command.length : newline + 1;
              break;
            }
            if (newline === -1) break;
            line = newline + 1;
          }
          current.scripts.push(command.slice(at, bodyEnd));
          at = next;
        }
        // The line the heredoc started on ends with it: what follows is the next command.
        endSegment();
        i = at;
      } else {
        endSegment();
        i += 1;
      }
    } else if (';&|()`'.includes(char)) {
      // An unquoted `$(…)` or backtick ends this parse's word, but not the shell's: the shell puts
      // the output in. A redirect it ends still has a target, so it is kept, empty.
      // A `$(…)` whose output is read without running it stays in the word, as the shell's does.
      KNOWN_OUTPUT.lastIndex = i - 1;
      const known = char === '(' && word.endsWith('$') ? KNOWN_OUTPUT.exec(command) : null;
      if (known) {
        word += command.slice(i, i - 1 + known[0].length);
        i += known[0].length - 1;
        continue;
      }
      // A `(` straight after an unquoted wildcard is a zsh glob qualifier: kept with the word.
      // Its text is the qualifier's, never a command of its own.
      if (char === '(' && inWord && /[*?\]]$/.test(word) && !inBackticks) {
        const close = command.indexOf(')', i + 1);
        if (close !== -1) {
          facts.qualifier = command.slice(i + 1, close);
          i = close + 1;
          continue;
        }
      }
      const opens = (char === '(' && word.endsWith('$')) || (char === '`' && !inBackticks);
      if (char === '`') inBackticks = !inBackticks;
      if (opens) {
        if (char === '(') word = word.slice(0, -1);
        inWord = word.length > 0 || nextIsRedirect;
        if (inWord) facts.cut = true;
      }
      // `&>` and `2>&1` write or copy; `&` only ends a command when no `>` leads to or from it.
      // The `&` of `|&` ends an empty command, which hands the pipe on.
      if (char === '&' && (command[i + 1] === '>' || command[i - 1] === '>')) {
        endWord();
        i += 1;
        continue;
      }
      // A lone `|` (or `|&`) pipes; `||` runs the next command on failure.
      endSegment(char === '|' && command[i + 1] !== '|' && command[i - 1] !== '|');
      i += 1;
    } else if (char === '<' || char === '>') {
      endWord();
      // `>` writes, and so does `<>`, which opens the file to read and write.
      nextIsRedirect = char === '>' || (char === '<' && command[i + 1] === '>');
      // `<<<` is a here-string: its word is text, and it never opens a heredoc.
      while (char === '<' && command[i + 1] === '<') i += 1;
      // `>>` appends, and `>|` and zsh's `>!` overwrite: the next word is the target either way.
      while (
        command[i + 1] === '>' ||
        command[i + 1] === '|' ||
        (nextIsRedirect && command[i + 1] === '!')
      ) {
        i += 1;
      }
      i += 1;
    } else if (char === ' ' || char === '\t' || char === '\r') {
      endWord();
      i += 1;
    } else {
      if (char === '$') dollarAt = word.length;
      if (char === '$') bare = { end: i, run: bare.end === i - 1 ? bare.run + 1 : 1 };
      if (char === '$' && command[i + 1] === '"') facts.undecoded = true;
      word += char;
      inWord = true;
      i += 1;
    }
  }
  endSegment();
  return segments;
}

/** The first character a word takes from `at` on, past the quotes that open there. */
function firstAdded(command: string, at: number): string | undefined {
  let next = at;
  while (command[next] === '"' || command[next] === "'") next += 1;
  if (command[next] === '$' && command[next + 1] === "'") return command[next + 2];
  return command[next] === '\\' ? command[next + 1] : command[next];
}

/**
 * Open `{a,b}` alternatives, keeping `${…}` for the variable step. A word with a space in it was
 * quoted, so a shell opens none of its braces, and a script's `{a, b}` is the script's.
 *
 * @param word - A word.
 * @returns What it opens into, or `null` when that is too much to check.
 */
export function expandBraces(word: string): string[] | null {
  if (/\s/.test(word) || !word.includes('{')) return [word];
  if (word.length > MAX_BRACE_WORD) return null;
  const results: string[] = [];
  const pending = [word];
  while (pending.length > 0) {
    const next = pending.pop()!;
    const group = firstBraceGroup(next);
    if (!group) {
      results.push(next);
      continue;
    }
    const parts = next.slice(group.start + 1, group.end).split(',');
    // Counted before any is built: a single group can name thousands.
    if (results.length + pending.length + parts.length > MAX_BRACE_RESULTS) return null;
    for (const part of parts) {
      pending.push(`${next.slice(0, group.start)}${part}${next.slice(group.end + 1)}`);
    }
  }
  return results;
}

/** The first `{a,b}` with no brace inside, skipping `${…}`. A scan, so a run of commas stays linear. */
function firstBraceGroup(word: string): { start: number; end: number } | undefined {
  let open = -1;
  let comma = false;
  for (let i = 0; i < word.length; i++) {
    const char = word[i];
    if (char === '{') {
      open = word[i - 1] === '$' ? -1 : i;
      comma = false;
    } else if (char === ',') {
      comma = true;
    } else if (char === '}') {
      if (open !== -1 && comma) return { start: open, end: i };
      open = -1;
    }
  }
  return undefined;
}

/** A variable's name, read at a set place. */
const VARIABLE_NAME = /[A-Za-z_]\w*/y;

/**
 * Put in `~` at a word's start and any `$NAME`, `${NAME}` or `${NAME:-default}` it knows. An
 * unknown name stays as text, which names no real path: the known limit, stated above.
 *
 * A scan rather than a regex, so an unclosed run of `${A:- ` stays linear with no limit on a
 * default's length, and what variables add is counted before it is built: `a1=$a0$a0…` lines
 * multiply, and 344 bytes of them ran the server out of memory.
 *
 * @param word - A word.
 * @param home - The home folder.
 * @param vars - The variables known here.
 * @returns The word, or `null` when variables would add too much to it.
 */
export function expandVariables(
  word: string,
  home: string,
  vars: Readonly<Record<string, string | undefined>>
): string | null {
  return expandAt(word, home, vars, 0);
}

/** How deep `${A:-${B:-…}}` defaults are opened before the word counts as too much. */
const MAX_DEFAULT_DEPTH = 8;

/**
 * Where the `${…}` whose operator text starts at `from` closes, counting the `${` inside it;
 * `-1` when it never does.
 *
 * @param word - The word.
 * @param from - Just past the operator.
 */
export function closingBrace(word: string, from: number): number {
  let depth = 1;
  for (let at = from; at < word.length; at++) {
    if (word.startsWith('${', at)) {
      depth += 1;
      at += 1;
    } else if (word[at] === '}' && --depth === 0) return at;
  }
  return -1;
}

/** {@link expandVariables}, `depth` defaults deep. */
function expandAt(
  word: string,
  home: string,
  vars: Readonly<Record<string, string | undefined>>,
  depth: number
): string | null {
  if (depth > MAX_DEFAULT_DEPTH) return null;
  let named = '';
  let at = 0;
  let added = 0;
  while (at < word.length) {
    const dollar = word.indexOf('$', at);
    if (dollar === -1) break;
    named += word.slice(at, dollar);
    at = dollar + 1;
    const braced = word[at] === '{';
    VARIABLE_NAME.lastIndex = braced ? at + 1 : at;
    const name = VARIABLE_NAME.exec(word)?.[0];
    let value: string | undefined;
    let end = at;
    if (name !== undefined) {
      const after = dollar + (braced ? 2 : 1) + name.length;
      if (!braced) {
        value = vars[name] ?? word.slice(dollar, after);
        end = after;
      } else if (word[after] === '}') {
        value = vars[name] ?? word.slice(dollar, after + 1);
        end = after + 1;
      } else if ('-=+?'.includes(word[word[after] === ':' ? after + 1 : after] ?? ' ')) {
        const colon = word[after] === ':';
        const op = word[colon ? after + 1 : after]!;
        const close = closingBrace(word, after);
        // No close here means none later either: the rest is text, in one step.
        if (close === -1) {
          named += '$';
          break;
        }
        // As the shell reads it: `:` counts a set but empty value as unset, and `+` gives its
        // word when the name is set. A name not known here counts as unset, as before.
        const known = vars[name];
        const unset = known === undefined || (colon && known === '');
        const usesWord = op === '+' ? known === undefined || !unset : unset;
        if (usesWord) {
          const inner = expandAt(
            word.slice(colon ? after + 2 : after + 1, close),
            home,
            vars,
            depth + 1
          );
          if (inner === null) return null;
          value = inner;
        } else value = op === '+' ? '' : known;
        end = close + 1;
      }
    }
    if (value === undefined) {
      named += '$';
      continue;
    }
    added += value.length;
    if (added > MAX_VARIABLE_GROWTH) return null;
    named += value;
    at = end;
  }
  named += word.slice(at);
  return named === '~' || named.startsWith('~/') ? `${home}${named.slice(1)}` : named;
}

/** The longest name a path can have on the systems DorkOS runs on (macOS's `PATH_MAX`). */
const MAX_PATH_NAME = 1_024;

/** Whether a stretch of text could be one path, spaces and all: one line, and not too long. */
function couldBePath(text: string): boolean {
  return (
    text.length > 0 && text.length <= MAX_PATH_NAME && !text.startsWith('-') && !/\n/.test(text)
  );
}

/**
 * The pieces of a word that could each be a path: the whole word, each quoted string in it, and
 * what is left when it is cut at anything a path rarely holds. So `--file=/x` and a script's
 * `open('/x')` both give `/x`, and a path with a space in it (`~/Library/Application Support/…`,
 * as an interpreter's argument or inside `open('…')`) is also tried whole (DOR-3613).
 *
 * @param word - A word, already opened.
 */
export function pathPieces(word: string): string[] {
  const pieces = word
    .split(/[\s'"`(),;:<>|&=]+|[{}]/)
    .map((piece) => piece.replace(/^-[A-Za-z]+(?=[/~.])/, ''))
    .filter((piece) => piece.length > 0 && !piece.startsWith('-'));
  const quoted = [...word.matchAll(/'([^'\n]*)'|"([^"\n]*)"|`([^`\n]*)`/g)]
    .map((match) => match[1] ?? match[2] ?? match[3] ?? '')
    .filter(couldBePath);
  const whole = couldBePath(word) ? [word] : [];
  return [...new Set([...whole, ...quoted, ...pieces])];
}
