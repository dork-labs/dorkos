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
import { KNOWN_OUTPUT } from './known-outputs.js';
import {
  arithmeticAt,
  arithmeticWithin,
  opensArithmetic,
  type ArithmeticWithin,
} from './shell-arithmetic.js';
import {
  dropDeeper,
  heredocAt,
  readBodies,
  takeReady,
  type WaitingHeredoc,
} from './shell-expansion.js';
import {
  BEFORE_COMMAND,
  bodyExpansions,
  expansionAt,
  MAX_SUBSTITUTION_DEPTH,
  olderEnd,
  readSubstitution,
  spend,
  SUBSTITUTION_WORK,
  TooMuch,
  type SubstitutionBudget,
} from './shell-substitution.js';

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

/**
 * Split a command line into its commands. Never throws: an unclosed quote just ends the word, and
 * text too much to tell adds a command marked unreadable.
 *
 * @param command - The command line.
 * @param shared - What every parse of the command shares; leave it out for a command on its own.
 */
export function parseShell(command: string, shared: ParseShared = parseShared()): ShellSegment[] {
  return parseWithin(command, shared.within, { scope: [], shared });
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

/** A fresh {@link ParseShared}, for one command. */
export function parseShared(): ParseShared {
  return { ids: 0, budget: { left: SUBSTITUTION_WORK }, within: arithmeticWithin() };
}

/** Where a parse sits: the subshells around it, and what every parse of one command shares. */
interface ParsePlace {
  scope: number[];
  shared: ParseShared;
  /** Bash 3.2's reading, where every `$(…)` ends where bash 3.2 ends it. */
  older?: true;
}

/** A `$(…)` with no parentheses inside, or a backtick, read where it starts. */
const PLAIN_SUBSTITUTION = /\$\(([^()]*)\)|`([^`]*)`/y;

/** How many subshells deep a command is read before that is too much to tell. */
const MAX_SCOPE_DEPTH = 64;

/** A `(`, backtick or `case` the parse is inside. */
interface Opened {
  id: number;
  /** A `$(…)` or backtick, whose output joins the word around it. */
  substitution?: true;
  /** A `case`, whose patterns end in a `)` that closes nothing. */
  isCase?: true;
  /** An array's `(` (`arr=(…)`): its words are no commands, and a `<<` there opens nothing. */
  array?: true;
  /** In a `case`: before its `in`. */
  head?: boolean;
  /** In a `case`: where patterns go, after `in` or `;;`; only `esac` is a keyword there. */
  patterns?: boolean;
  /** How many `${` were open when it opened: a `(` or `)` inside a newer one is its text. */
  params: number;
}

/** A heredoc waiting for its body. */
type PendingHeredoc = WaitingHeredoc<ShellSegment>;

/** {@link parseShell}, for a command that may sit inside arithmetic or a substitution. */
function parseWithin(command: string, within: ArithmeticWithin, place: ParsePlace): ShellSegment[] {
  const segments: ShellSegment[] = [];
  const opened: Opened[] = [];
  // Where each `case` sits in `opened`, so `esac` finds the last one at once.
  const caseAt: number[] = [];
  // How many `${` are open.
  let params = 0;
  // The scope here, built again only when `opened` changes: every command takes it.
  let scopeCache: number[] | undefined;
  const scopeHere = (): number[] =>
    (scopeCache ??= [...place.scope, ...opened.flatMap((one) => (one.isCase ? [] : [one.id]))]);
  const child = (outer = scopeHere()): ParsePlace => ({
    scope: [...outer, ++place.shared.ids],
    shared: place.shared,
    ...(place.older ? { older: true as const } : {}),
  });
  function tooMuch(): void {
    if (within.budget.marked) return;
    within.budget.marked = true;
    segments.push({ words: [], redirects: [''], scripts: [], unreadable: true });
  }
  /** Read the commands a substitution runs, in a scope of their own. */
  const run = (text: string, into = segments, outer?: number[]): void => {
    if (within.depth >= MAX_SUBSTITUTION_DEPTH) return tooMuch();
    into.push(...parseWithin(text, { ...within, depth: within.depth + 1 }, child(outer)));
  };
  const arithmetic =
    (text: string, into = segments, outer?: number[]) =>
    (open: number) =>
      arithmeticAt(text, open, {
        within,
        into,
        read: (inner, deeper) => parseWithin(inner, deeper, child(outer)),
      });
  let readOlder = false;
  const olderReading: ShellSegment[] = [];
  /** Read the whole text again the way bash 3.2 does, once: a `$(…)` in it ends elsewhere there. */
  const again = (): void => {
    if (place.older || readOlder) return;
    readOlder = true;
    spend(place.shared.budget, command.length);
    const older = parseWithin(command, within, { ...child(place.scope), older: true });
    // That reading starts where this text starts, whatever the commands before here moved, and
    // comes after this one, so going back into a scope here never forgets its `cd`.
    for (const segment of older) segment.restart ??= place.scope.length;
    olderReading.push(...older);
  };
  /** Stop reading what is too much to tell: mark it, unless only bash versions disagree on it. */
  const gaveUp = (error: unknown, quietly = false): void => {
    if (!(error instanceof TooMuch)) throw error;
    if (!quietly || place.shared.budget.left < 0) tooMuch();
  };
  /** Read the expansion at `at` in double quotes: just past it, or `-1`. */
  const expansion = (at: number): number => {
    try {
      const reading = { budget: place.shared.budget, run, again, arithmetic: arithmetic(command) };
      return expansionAt(command, at, { ...reading, place: 'quotes', older: place.older === true });
    } catch (error) {
      gaveUp(error);
      // A `$(…)` with no parentheses inside, or a backtick, still has its commands read.
      PLAIN_SUBSTITUTION.lastIndex = at;
      const plain = PLAIN_SUBSTITUTION.exec(command);
      if (plain) run(plain[1] ?? plain[2] ?? '');
      return -1;
    }
  };
  /** Read what a heredoc body bash expands runs, just before the command it belongs to. */
  const expandBody = (body: string, heredoc: PendingHeredoc): void => {
    const found: ShellSegment[] = [];
    try {
      bodyExpansions(body, {
        budget: place.shared.budget,
        run: (text) => run(text, found, heredoc.scope),
        arithmetic: arithmetic(body, found, heredoc.scope),
        older: place.older === true,
      });
    } catch (error) {
      gaveUp(error);
    }
    if (found.length === 0) return;
    const at = segments.indexOf(heredoc.owner);
    segments.splice(at === -1 ? segments.length : at, 0, ...found);
  };
  /** An unquoted `$(…)` at `dollar`: in bash 3.2's reading, just past where bash 3.2 ends it. */
  const unquoted = (dollar: number): number => {
    try {
      if (place.older) return olderEnd(command, dollar + 2, place.shared.budget, 0);
      // This reading follows bash 5 and zsh; when bash 3.2 ends it elsewhere, read that way too.
      if (readSubstitution(command, dollar, place.shared.budget).older !== undefined) again();
    } catch (error) {
      gaveUp(error, !place.older);
      // Where bash 5's end can't be told, bash 3.2's reading is read all the same.
      try {
        again();
      } catch (inner) {
        gaveUp(inner);
      }
    }
    return -2;
  };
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
  // Whether a quote or `\` went into the word: then it is never a keyword.
  let wordQuoted = false;
  let inBackticks = false;
  let nextIsRedirect = false;
  // Whether the next word is a command's first, where `case` and `esac` are keywords.
  let commandStart = true;
  // Just past a substitution's close: a `#` there is part of the word, not a comment.
  let wordGoesOn = -1;
  // Just past a `<` or `>` operator: an `&` there is part of it (`2>&1`, `<&0`).
  let afterRedirect = -1;
  // The next `)` after the last glob qualifier looked for, or `-1` when there is none.
  let nextClose = 0;
  const heredocs: PendingHeredoc[] = [];
  // The last run of bare `$`, outside quotes and escapes: only an odd run ends in one that expands.
  let bare = { end: -2, run: 0 };
  // Where in the word the last `$` the shell expands was put, so `"$TMPDIR"page.html` keeps its
  // variable's name apart from the text after it: the word becomes `${TMPDIR}page.html`.
  let dollarAt = -1;
  // The last run of quote marks walked past, so a long run of `""` is walked once, not once a pair.
  let quotes = { from: -1, to: -1 };
  /** The first character a word takes from `at` on, past the quotes that open there. */
  const firstAdded = (at: number): string | undefined => {
    if (at < quotes.from || at > quotes.to) {
      let next = at;
      while (command[next] === '"' || command[next] === "'") next += 1;
      quotes = { from: at, to: next };
    }
    const next = quotes.to;
    if (command[next] === '$' && command[next + 1] === "'") return command[next + 2];
    return command[next] === '\\' ? command[next + 1] : command[next];
  };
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
        const plain = !known && !wordQuoted && current.redirects.length === 0;
        const top = opened.at(-1);
        if (top?.isCase && (top.head || top.patterns)) {
          // `case x in`, then patterns: a pattern spelled `case` opens nothing.
          if (plain && top.head && word === 'in') [top.head, top.patterns] = [false, true];
          else if (plain && top.patterns && word === 'esac') opensOrEnds(word);
        } else if (commandStart && plain) opensOrEnds(word);
        commandStart &&= plain && BEFORE_COMMAND.has(word);
        current.words.push(word);
        current.wordFacts!.push(known);
      }
      nextIsRedirect = false;
    }
    word = '';
    facts = {};
    inWord = false;
    wordQuoted = false;
    dollarAt = -1;
  };
  // What a `|` at `i` pipes from: the command before it, or, after a `)` or a backtick that
  // closes a group or a `$(…)`, a command that cannot be read here.
  const feeder = (): ShellSegment | undefined =>
    /[)`]\s*$/.test(command.slice(Math.max(0, i - 64), i))
      ? { words: [')'], redirects: [], scripts: [] }
      : segments.at(-1);
  const endSegment = (piped = false, background = false): void => {
    endWord();
    nextIsRedirect = false;
    const empty = current.words.length === 0 && current.redirects.length === 0;
    if (!empty && (piped || background || place.scope.length > 0 || opened.length > 0)) {
      // A command that pipes into the next, or runs in the background, runs in a subshell.
      current.scope = piped || background ? [...scopeHere(), ++place.shared.ids] : scopeHere();
    }
    if (!empty && background) current.background = true;
    if (!empty) segments.push(current);
    // A line break after `|`, or the `&` of `|&`, leaves the pipe open: the next command still
    // reads its output.
    const from = piped ? feeder() : empty ? current.pipedFrom : undefined;
    current = { ...fresh(), ...(from ? { pipedFrom: from } : {}) };
    commandStart = true;
  };
  /** How many substitutions are open. */
  const substitutions = (): number => opened.filter((one) => one.substitution).length;
  /** Open a scope, unless that is too deep to tell. */
  const open = (entry: Omit<Opened, 'params'>): void => {
    if (opened.length >= MAX_SCOPE_DEPTH) return tooMuch();
    if (entry.isCase) caseAt.push(opened.length);
    opened.push({ ...entry, params });
    scopeCache = undefined;
  };
  /** A command's first word `case` opens a `case`, and `esac` ends the last one. */
  function opensOrEnds(first: string): void {
    if (first === 'case') open({ id: 0, isCase: true, head: true });
    if (first !== 'esac') return;
    while (caseAt.length > 0 && !opened[caseAt.at(-1)!]?.isCase) caseAt.pop();
    const last = caseAt.pop();
    if (last !== undefined) opened.length = last;
    scopeCache = undefined;
  }

  let i = 0;
  while (i < command.length) {
    const char = command[i]!;
    // Inside a `${…}`, a space, `#`, `<<`, `(`, `)`, `;`, `&` or `|` is its text: `${x/)/y}`. A
    // `$(…)`, backtick or `<(…)` there still runs.
    const inParams = params > (opened.at(-1)?.params ?? 0);
    if (
      inParams &&
      /[\s#<>;&|()]/.test(char) &&
      char !== '\n' &&
      !(char === '(' && /[$<>=]/.test(command[i - 1] ?? ''))
    ) {
      word += char;
      inWord = true;
      i += 1;
      continue;
    }
    // `$((…))`, a `((…))` command and `$[…]` are arithmetic: one word, and a `<<` in them is a
    // shift, not a heredoc. The commands it runs are read on their own (`shell-arithmetic.ts`).
    const sum = opensArithmetic(command, i, { bare, inWord }) ? arithmetic(command)(i) : -1;
    if (sum !== -1) {
      word += command.slice(i, sum);
      inWord = true;
      i = sum;
    } else if (char === '\\' && command[i + 1] === '\n') {
      // A line continuation: the command carries on, as if the break weren't there.
      if (bare.end === i - 1) bare = { ...bare, end: i + 1 };
      i += 2;
    } else if (char === '\\' && inBackticks && (command[i + 1] === '$' || command[i + 1] === '`')) {
      // In backticks the shell takes the `\` out before it runs the text: `\$` expands there, and
      // `\`` nests another backtick, which this doesn't follow.
      if (command[i + 1] === '`') tooMuch();
      i += 1;
    } else if (char === '\\') {
      wordQuoted = true;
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
      wordQuoted = true;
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
      wordQuoted = true;
      keepNameApart(command[i + 1]);
      const close = command.indexOf(char, i + 1);
      // In backticks a quote never reaches past the closing backtick: the shell finds that first.
      const tick = inBackticks ? command.indexOf('`', i + 1) : -1;
      const cut = tick !== -1 && (close === -1 || tick < close);
      const end = cut ? tick : close === -1 ? command.length : close;
      const text = command.slice(i + 1, end);
      for (const match of text.matchAll(/[$`]/g)) {
        (facts.literal ??= []).push(word.length + match.index);
      }
      word += text;
      inWord = true;
      i = cut ? end : end + 1;
    } else if (char === '"') {
      wordQuoted = true;
      keepNameApart(command[i + 1]);
      inWord = true;
      i += 1;
      // A `${…}` in double quotes holds quotes of its own: `"${x:-"a b"}"`.
      let inner = 0;
      let nested = false;
      while (i < command.length && (command[i] !== '"' || inner > 0)) {
        // In backticks the closing backtick ends the quotes too: the shell finds it first.
        if (inBackticks && command[i] === '`') break;
        if (command[i] === '"') {
          nested = !nested;
          i += 1;
          continue;
        }
        if (command.startsWith('${', i)) inner += 1;
        else if (command[i] === '}' && inner > 0 && !nested) inner -= 1;
        // Inside double quotes a backslash only escapes these, so `\"` never ends the word.
        if (command[i] === '\\' && '"\\$`'.includes(command[i + 1] ?? '')) {
          i += 1;
          keepLiteral(command[i]);
        } else if (command.startsWith('$$', i)) {
          // The shell's id: no expansion opens on its second `$`.
          dollarAt = word.length;
          word += '$';
          i += 1;
        } else if (command[i] === '$' || command[i] === '`') {
          // A `$(…)`, backtick or arithmetic here runs, and its output joins the word. One whose
          // output is read without running it stays in the word, as it does outside quotes.
          if (command[i] === '$') dollarAt = word.length;
          KNOWN_OUTPUT.lastIndex = i;
          const end = KNOWN_OUTPUT.test(command) ? KNOWN_OUTPUT.lastIndex : expansion(i);
          if (end !== -1) {
            word += command.slice(i, end);
            i = end;
            continue;
          }
        }
        word += command[i] ?? '';
        i += 1;
      }
      // A `${` never closed: the shell reads on to the end and runs none of it.
      if (inner > 0) tooMuch();
      if (command[i] === '"') i += 1;
      keepNameApart(firstAdded(i));
    } else if (char === '#' && !inWord && i !== wordGoesOn) {
      // A comment runs to the end of the line, or in backticks to the closing one.
      const newline = command.indexOf('\n', i);
      const tick = inBackticks ? command.indexOf('`', i) : -1;
      const end = newline === -1 ? command.length : newline;
      i = tick !== -1 && tick < end ? tick : end;
    } else if (command.startsWith('<<', i) && command[i + 2] !== '<' && !opened.at(-1)?.array) {
      endWord();
      const heredoc = heredocAt(command, i);
      if (heredoc) {
        const { delimiter, tabs, quoted, end } = heredoc;
        const scope = scopeHere();
        heredocs.push({
          delimiter,
          tabs,
          quoted,
          owner: current,
          scope,
          subs: substitutions(),
          params,
          inBackticks,
        });
        i = end;
      } else {
        i += 2;
      }
    } else if (char === '\n') {
      const pending = takeReady(heredocs, substitutions(), params);
      if (pending.length > 0) {
        const { bodies, next } = readBodies(command, i + 1, pending);
        for (const [at, heredoc] of pending.entries()) {
          // Its command reads it, and so does the command the line ends on: `cat <<EOF | sh`.
          heredoc.owner.scripts.push(bodies[at]!);
          if (heredoc.owner !== current) current.scripts.push(bodies[at]!);
          // A body in backticks whose `\`` or `\$` the shell would take out is too much to tell.
          if (heredoc.inBackticks && /\\[`$]/.test(bodies[at]!)) tooMuch();
          if (!heredoc.quoted) expandBody(bodies[at]!, heredoc);
        }
        // The line the heredoc started on ends with it: what follows is the next command.
        endSegment();
        i = next;
      } else {
        endSegment();
        i += 1;
      }
    } else if (';&|()`'.includes(char)) {
      const top = opened.at(-1);
      // Where `case` patterns go, `(` and `|` are pattern syntax.
      if (top?.patterns && (char === '(' || char === '|')) {
        endWord();
        i += 1;
        continue;
      }
      // `;;`, `;&` and `;|` end a pattern's commands: patterns come next.
      if (top?.isCase && char === ';' && /[;&|]/.test(command[i + 1] ?? '')) top.patterns = true;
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
      // In bash 3.2's reading, a `$(…)` ends where bash 3.2 ends it, and stays in the word.
      const close = char === '(' && word.endsWith('$') ? unquoted(i - 1) : -2;
      if (close !== -2) {
        const end = close === -1 ? command.length : close;
        run(command.slice(i + 1, end));
        word += command.slice(i, end + 1);
        inWord = true;
        i = end + 1;
        continue;
      }
      // A `(` straight after an unquoted wildcard is a zsh glob qualifier: kept with the word.
      // Its text is the qualifier's, never a command of its own.
      if (char === '(' && inWord && /[*?\]]$/.test(word) && !inBackticks) {
        // The read only moves forward, so one search serves every `(` before the `)` it found.
        if (nextClose !== -1 && nextClose <= i) nextClose = command.indexOf(')', i + 1);
        const close = nextClose;
        if (close !== -1) {
          facts.qualifier = command.slice(i + 1, close);
          i = close + 1;
          continue;
        }
      }
      // `<(…)`, `>(…)` and zsh's `=(…)` run their commands as a substitution does; a `(` after
      // an assignment's `=` opens an array, except inside a `${…}` (`${x:=(…)}`).
      const prev = command[i - 1] ?? '';
      const array = char === '(' && prev === '=' && word !== '=' && !inParams;
      const processes = char === '(' && (/[<>]/.test(prev) || (prev === '=' && !array));
      const opens = (char === '(' && word.endsWith('$')) || (char === '`' && !inBackticks);
      const closesBacktick = char === '`' && inBackticks;
      if (char === '`') inBackticks = !inBackticks;
      if (opens) {
        if (char === '(') word = word.slice(0, -1);
        inWord = word.length > 0 || nextIsRedirect;
        if (inWord) facts.cut = true;
      }
      // `&>`, `2>&1` and `<&0` write or copy; `&` ends a command only when no `<` or `>` is next to it.
      // The `&` of `|&` ends an empty command, which hands the pipe on.
      if (char === '&' && (command[i + 1] === '>' || i === afterRedirect)) {
        endWord();
        i += 1;
        continue;
      }
      // A lone `|` (or `|&`) pipes; `||` runs the next command on failure. A lone `&` runs the
      // command before it in the background.
      const lone = command[i + 1] !== char && !/[;|&]/.test(command[i - 1] ?? '');
      endSegment(char === '|' && lone, char === '&' && lone);
      // A subshell, `$(…)` or backtick opens a scope of its own, and its close ends it. A `case`
      // pattern's `)` closes nothing.
      if (char === '(' || (char === '`' && opens)) {
        const substitution = opens || processes ? { substitution: true as const } : {};
        open({
          id: ++place.shared.ids,
          ...substitution,
          ...(array ? { array: true as const } : {}),
        });
      } else if (char === ')' && opened.at(-1)?.patterns) {
        opened.at(-1)!.patterns = false;
      } else if ((char === ')' && !opened.at(-1)?.isCase) || closesBacktick) {
        const closed = opened.pop();
        scopeCache = undefined;
        if (closed) params = closed.params;
        if (closed?.substitution) {
          wordGoesOn = i + 1;
          // A heredoc opened inside it has its body inside it, never on the lines after it.
          dropDeeper(heredocs, substitutions());
        }
      }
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
      afterRedirect = i;
    } else if (char === ' ' || char === '\t' || char === '\r') {
      endWord();
      i += 1;
    } else {
      if (char === '$') dollarAt = word.length;
      if (char === '$') bare = { end: i, run: bare.end === i - 1 ? bare.run + 1 : 1 };
      if (char === '$' && command[i + 1] === '"') facts.undecoded = true;
      // A `${` that expands opens one; its `}` closes it.
      if (char === '$' && command[i + 1] === '{' && bare.run % 2 === 1) params += 1;
      else if (char === '}' && params > (opened.at(-1)?.params ?? 0)) params -= 1;
      word += char;
      inWord = true;
      i += 1;
    }
  }
  endSegment();
  // A `${` never closed: bash reads on to the end and runs none of it.
  if (params > 0) tooMuch();
  segments.push(...olderReading);
  return segments;
}
