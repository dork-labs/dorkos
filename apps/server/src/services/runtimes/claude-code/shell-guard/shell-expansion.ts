/**
 * How the shell opens a word once it is read: `{a,b}` alternatives, `~`, variables and their
 * defaults, a `for` list's variable, and the pieces of a word that could each be a path; and
 * heredocs as bash reads them, the delimiter after `<<` and where each body ends (DOR-3300).
 *
 * @module services/runtimes/claude-code/shell-guard/shell-expansion
 */

/** The most brace alternatives one word opens into before it counts as too much to check. */
const MAX_BRACE_RESULTS = 256;
/** A word this long, with no spaces, opening braces, counts as too much to check. */
const MAX_BRACE_WORD = 1_024;
/** The most variables may add to one word or one assigned value before it counts as too much. */
const MAX_VARIABLE_GROWTH = 64 * 1_024;
/** The longest path any platform here opens (Linux); a longer piece names nothing that exists. */
export const MAX_PATH_PIECE = 4_096;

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

/**
 * A word with each plain `$NAME` written as `${NAME}`, which names the same variable.
 *
 * @param word - A word.
 */
export function bracedVariables(word: string): string {
  // Only outside a `${…}`: inside one, a brace added would close it early (`${HOME:-$X}`).
  let depth = 0;
  return word.replace(/\$\{|\}|\$([A-Za-z_]\w*)/g, (whole, name: string | undefined) => {
    if (whole === '${') depth += 1;
    else if (whole === '}') depth = Math.max(0, depth - 1);
    else if (depth === 0) return `\${${name}}`;
    return whole;
  });
}

/** A function a command defines: `f() …` or `function f …`. */
export const DEFINES =
  /(?:^|[\s;&|(){}])(?:function\s+([A-Za-z_][\w.-]*)|([A-Za-z_][\w.-]*)\s*\(\s*\))/g;

/** One use of a `for` list's variable in a word: `${name}`, or `${name<op>default}`. */
export interface ListUse {
  start: number;
  end: number;
  op: string;
  fallback: string;
}

/** The operators whose `${name<op>…}` gives the variable's value once it is set. */
const SET_VALUE_OPS = /^(?::?[-=?])/;

/**
 * Where a word uses a `for` list's variable, already braced by {@link bracedVariables}; `null`
 * when it uses it in a form whose value cannot be read here (`${d#…}`, `${d/…}`, `${d:0}`).
 *
 * @param word - A word.
 * @param name - The list's variable.
 */
export function listUses(word: string, name: string): ListUse[] | null {
  const uses: ListUse[] = [];
  const opener = `\${${name}`;
  let start = word.indexOf(opener);
  while (start !== -1) {
    const at = start + opener.length;
    const use = listUseAt(word, start, at);
    if (use === null) return null;
    if (use !== undefined) uses.push(use);
    start = word.indexOf(opener, use?.end ?? at);
  }
  // A plain `$d` is left unbraced inside another `${…}` (`${E:-$d}`): it is a use there too.
  for (const plain of word.matchAll(new RegExp(`\\$${name}(?!\\w)`, 'g'))) {
    const end = plain.index + plain[0].length;
    if (!uses.some((use) => plain.index >= use.start && plain.index < use.end)) {
      uses.push({ start: plain.index, end, op: '', fallback: '' });
    }
  }
  return uses.sort((one, other) => one.start - other.start);
}

/**
 * The use of a list's variable whose `${name` runs from `start` to `at`: `undefined` when it is a
 * longer name, `null` when its form cannot be read.
 */
function listUseAt(word: string, start: number, at: number): ListUse | null | undefined {
  if (word[at] === '}') return { start, end: at + 1, op: '', fallback: '' };
  // A longer name (`${dir}` for a list named `d`) is another variable.
  if (/\w/.test(word[at] ?? '')) return undefined;
  const op = SET_VALUE_OPS.exec(word.slice(at, at + 2))?.[0];
  if (op === undefined) return null;
  let depth = 1;
  let end = at + op.length;
  for (; end < word.length && depth > 0; end += 1) {
    if (word.startsWith('${', end)) {
      depth += 1;
      end += 1;
    } else if (word[end] === '}') depth -= 1;
  }
  if (depth > 0) return null;
  return { start, end, op, fallback: word.slice(at + op.length, end - 1) };
}

/**
 * A word with each use of a list's variable given one value from the list.
 *
 * @param word - A word.
 * @param uses - Where it uses the variable, from {@link listUses}.
 * @param value - The value to give it.
 */
export function withListValue(word: string, uses: readonly ListUse[], value: string): string {
  let out = '';
  let from = 0;
  for (const use of uses) {
    // `${d:-x}` with `d` set empty gives `x`; every other form gives the value.
    const given = value === '' && (use.op === ':-' || use.op === ':=') ? use.fallback : value;
    out += `${word.slice(from, use.start)}${given}`;
    from = use.end;
  }
  return out + word.slice(from);
}

/** A heredoc a command opened, whose body starts at the next line. */
export interface Heredoc {
  delimiter: string;
  /** `<<-`: tabs at the start of each line, the delimiter's included, are taken out. */
  tabs: boolean;
  /** Its delimiter had a quote or `\`: the body stays as written, and a `\` never joins lines. */
  quoted: boolean;
}

/**
 * The heredoc operator at `at` (`<<`, not `<<<`): its delimiter and where its word ends, or
 * `undefined` when no word follows. Any quote or `\` in the word keeps the body from expanding.
 *
 * @param text - The text it sits in.
 * @param at - Where its `<<` is.
 */
export function heredocAt(text: string, at: number): (Heredoc & { end: number }) | undefined {
  const tabs = text[at + 2] === '-';
  let next = at + (tabs ? 3 : 2);
  // A `\` and a line break join the lines, before the word as inside it.
  while (text[next] === ' ' || text[next] === '\t' || text.startsWith('\\\n', next)) {
    next += text[next] === '\\' ? 2 : 1;
  }
  let delimiter = '';
  let quoted = false;
  // A backtick ends it too: in one, the heredoc's word ends where the backtick's text does.
  while (next < text.length && !/[\s;&|()<>`]/.test(text[next]!)) {
    const char = text[next]!;
    if (text.startsWith('\\\n', next)) {
      next += 2;
    } else if (char === '\\') {
      quoted = true;
      delimiter += text[next + 1] ?? '';
      next += 2;
    } else if (char === '$' && (text[next + 1] === "'" || text[next + 1] === '"')) {
      // `$'E'` and `$"E"` are quotes too.
      next += 1;
    } else if (char === "'" || char === '"') {
      quoted = true;
      const close = text.indexOf(char, next + 1);
      const end = close === -1 ? text.length : close;
      delimiter += text.slice(next + 1, end);
      next = end + 1;
    } else {
      delimiter += char;
      next += 1;
    }
  }
  return delimiter === '' && !quoted ? undefined : { delimiter, tabs, quoted, end: next };
}

/** Whether the line from `from` to `end` ends in an odd run of `\`, which joins the next to it. */
function joins(text: string, from: number, end: number): boolean {
  let at = end - 1;
  while (at >= from && text[at] === '\\') at -= 1;
  return (end - 1 - at) % 2 === 1;
}

/**
 * The bodies of the heredocs whose bodies start at `at`, in order, read line by line, and where
 * the text goes on after the last one. A body that never closes runs to the end.
 *
 * @param text - The text they sit in.
 * @param at - The start of the line after the one that opened them.
 * @param heredocs - The heredocs, in the order they were opened.
 */
export function readBodies(
  text: string,
  at: number,
  heredocs: readonly Heredoc[]
): { bodies: string[]; next: number } {
  const bodies: string[] = [];
  let line = at;
  for (const { delimiter, tabs, quoted } of heredocs) {
    // Line by line from here, never the whole rest per delimiter: 42,000 heredocs that all close
    // took 7 s when each one split what was left.
    const start = line;
    let bodyEnd = text.length;
    let next = text.length;
    while (line <= text.length) {
      let newline = text.indexOf('\n', line);
      let from = line;
      let end = newline === -1 ? text.length : newline;
      let written: string | undefined = text.slice(line, end);
      // In a body that expands, a `\` at a line's end joins the next line to it first. Only a line
      // about as short as the delimiter can match it, so a long one isn't built.
      while (!quoted && newline !== -1 && joins(text, from, end)) {
        from = newline + 1;
        newline = text.indexOf('\n', from);
        end = newline === -1 ? text.length : newline;
        const bare: string | undefined = tabs ? written?.replace(/^\t+/, '') : written;
        const short: boolean = bare !== undefined && bare.length <= delimiter.length + 1;
        written = short ? written!.slice(0, -1) + text.slice(from, end) : undefined;
      }
      if (written !== undefined && (tabs ? written.replace(/^\t+/, '') : written) === delimiter) {
        bodyEnd = Math.max(start, line - 1);
        next = newline === -1 ? text.length : newline + 1;
        break;
      }
      if (newline === -1) break;
      line = newline + 1;
    }
    bodies.push(text.slice(start, bodyEnd));
    line = next;
  }
  return { bodies, next: line };
}

/** A heredoc waiting for its body, with the command it belongs to. */
export interface WaitingHeredoc<Owner> extends Heredoc {
  owner: Owner;
  /** The scope its command runs in. */
  scope: number[];
  /** How many substitutions and `${` were open where it opened: its body waits until they close. */
  subs: number;
  params: number;
  /** Whether it opened inside backticks, whose `\`` and `\$` the shell takes out before it reads. */
  inBackticks: boolean;
}

/**
 * Take out the heredocs whose bodies start at this line break: a body starts on the line after its
 * `<<`, once every substitution and `${` opened on that line since has closed. They open in
 * nesting order, so a heredoc's counts never fall along the list, and the ready ones are the last.
 *
 * @param waiting - The heredocs waiting, in the order they opened.
 * @param subs - How many substitutions are open here.
 * @param params - How many `${` are open here.
 */
export function takeReady<Owner>(
  waiting: WaitingHeredoc<Owner>[],
  subs: number,
  params: number
): WaitingHeredoc<Owner>[] {
  let ready = waiting.length;
  while (ready > 0 && waiting[ready - 1]!.subs >= subs && waiting[ready - 1]!.params >= params) {
    ready -= 1;
  }
  return waiting.splice(ready);
}

/**
 * Drop the heredocs opened inside a substitution that just closed: their bodies were inside it.
 *
 * @param waiting - The heredocs waiting, in the order they opened.
 * @param subs - How many substitutions are still open.
 */
export function dropDeeper<Owner>(waiting: WaitingHeredoc<Owner>[], subs: number): void {
  while (waiting.length > 0 && waiting.at(-1)!.subs > subs) waiting.pop();
}

/**
 * The first character a word takes from `at` on, past the quotes that open there.
 *
 * @param command - The command line.
 * @param at - Where the word goes on.
 * @param quotes - The last run of quote marks walked past, kept between calls, so a long run of
 *   `""` is walked once, not once a pair.
 */
export function firstAddedAt(
  command: string,
  at: number,
  quotes: { from: number; to: number }
): string | undefined {
  if (at < quotes.from || at > quotes.to) {
    let next = at;
    while (command[next] === '"' || command[next] === "'") next += 1;
    [quotes.from, quotes.to] = [at, next];
  }
  const next = quotes.to;
  if (command[next] === '$' && command[next + 1] === "'") return command[next + 2];
  return command[next] === '\\' ? command[next + 1] : command[next];
}
