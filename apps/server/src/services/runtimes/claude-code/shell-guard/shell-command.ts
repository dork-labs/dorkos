/**
 * One shell command line as the guard reads it (DOR-3300): its commands, with what `sh -c`, `eval`
 * and `$(…)` run pulled out, each command's name, and how a word turns into real paths after its
 * variables, `cd`s and wildcards.
 *
 * @module services/runtimes/claude-code/shell-guard/shell-command
 */
import { lstatSync } from 'node:fs';
import path from 'node:path';
import { withKnownOutputs } from './known-outputs.js';
import {
  bracedVariables,
  expandBraces,
  expandVariables,
  listUses,
  MAX_PATH_PIECE,
  pathPieces,
  withListValue,
} from './shell-expansion.js';
import { parseShared, parseShell, type ShellSegment, type WordFacts } from './shell-words.js';
import {
  factsByWord,
  forList,
  knownOutputs,
  movesUnclearly,
  nameState,
  namesSetBy,
  redefinesFolderMoves,
  shiftFacts,
  unmodelledForm,
  wordUnclear,
  type UnclearWhy,
  type UnmodelledForm,
} from './word-exactness.js';
import { FILLED, type ParseShared } from './shell-substitution.js';
import { openGlob, type WorkBudget } from './shell-wildcards.js';

/** The most pieces one word may name before it counts as unreadable. */
const MAX_PIECES = 5_000;
/**
 * The work one check may do before the command counts as unreadable, across everything it does:
 * this runs in the server, before any card, on text an agent chose, so no one shape of command gets
 * its own limit to find a way around. Roughly a character handled; the costs below weigh the rest.
 */
const MAX_WORK = 4_000_000;
/** What one named path costs: it gets resolved, and then checked against every rule. */
const PATH_COST = 256;
/** The most `for` lists a command may hold before a word using a variable counts as unreadable. */
const MAX_FOR_LISTS = 64;
/** The most folders a command's `cd`s may reach: every named word is resolved against each. */
const MAX_CWDS = 64;
/** How deep `sh -c "sh -c …"` is followed. */
const MAX_NESTING = 3;

/** Words that open a block or run the next word as the command. */
const COMMAND_PREFIXES = new Set([
  'if',
  'then',
  'elif',
  'else',
  'while',
  'until',
  'do',
  '!',
  '{',
  'env',
  'sudo',
  'command',
  'builtin',
  'nice',
  'nohup',
  'time',
  'timeout',
  'xargs',
  'exec',
]);

/** Programs whose text argument or heredoc is itself a script. */
export const INTERPRETERS = new Set([
  'python',
  'python3',
  'node',
  'bun',
  'deno',
  'ruby',
  'perl',
  'php',
  'awk',
  'gawk',
  'sh',
  'bash',
  'zsh',
  'dash',
  'eval',
]);

/** Shells, whose script is more shell to read. */
export const SHELLS: ReadonlySet<string> = new Set(['sh', 'bash', 'zsh', 'dash']);

/**
 * A segment's command name and the words after it, past keywords, `env`, `sudo` and the like.
 *
 * @param segment - One command.
 */
export function commandOf(segment: ShellSegment): {
  verb: string;
  args: string[];
  viaXargs: boolean;
} {
  let at = 0;
  let viaXargs = false;
  while (at < segment.words.length) {
    const word = segment.words[at]!;
    const name = path.basename(word);
    // A `$(…)` after `env` or `nohup` may fill in nothing, an assignment or an option.
    if (/^[A-Za-z_]\w*=/.test(word) || word === FILLED) {
      at += 1;
    } else if (COMMAND_PREFIXES.has(name)) {
      viaXargs ||= name === 'xargs';
      at += 1;
      // A prefix's own options and their values: `nice -n 5`, `timeout 5s`, `sudo -u root`,
      // `xargs -I {} rm {}`.
      for (;;) {
        const next = segment.words[at] ?? '';
        if (/^-[unIgLP]$/.test(next)) at += 2;
        else if (/^(-.*|\d+(\.\d+)?[smhd]?)$/.test(next)) at += 1;
        else break;
      }
    } else {
      return {
        // zsh's `chdir` is `cd`.
        verb: name.replace(/^python[\d.]+$/, 'python').replace(/^chdir$/, 'cd'),
        args: segment.words.slice(at + 1),
        viaXargs,
      };
    }
  }
  return { verb: '', args: [], viaXargs };
}

/**
 * The text a program runs as a script: its heredocs, and the value of a flag that takes one.
 *
 * @param segment - One command.
 */
export function scriptTexts(segment: ShellSegment): string[] {
  const { verb, args } = commandOf(segment);
  if (!INTERPRETERS.has(verb)) return [];
  const inline = args.filter((_, i) => /^(-[A-Za-z]*[cepEr]|--eval)$/.test(args[i - 1] ?? ''));
  return [...segment.scripts, ...inline];
}

/**
 * Add what a segment runs through a shell or `eval` as segments of their own. {@link parseShell}
 * already reads what `$(…)` runs; each word's plain `$(…)` and backticks are read again here too,
 * so one this parse reads differently still counts. The load gate's classifier reads the same expansion
 * (DOR-4209), so both agree on what a command runs.
 *
 * @param segments - The commands {@link parseShell} found.
 * @param depth - How many shells deep this already is; callers leave it out.
 * @param shared - What the parses of every shell inside share; callers leave it out.
 */
export function withNested(
  segments: ShellSegment[],
  depth = 0,
  shared: ParseShared = parseShared()
): ShellSegment[] {
  if (depth >= MAX_NESTING) return segments;
  const out: ShellSegment[] = [];
  for (const segment of segments) {
    out.push(segment);
    const { verb, args } = commandOf(segment);
    const outer = segment.scope ?? [];
    // Another shell and a substitution run as a process of their own, so a `cd` in one ends with
    // it; `eval` runs here. Their numbers are below zero, apart from every subshell's.
    const own = (text: string) => inScope(parseShell(text, shared), [...outer, -++shared.ids]);
    const words = [...segment.words, ...segment.redirects];
    const plain = words.flatMap((word) =>
      [...word.matchAll(/\$\(([^()]*)\)|`([^`]*)`/g)].map((match) => match[1] ?? match[2] ?? '')
    );
    const inner = [
      ...(SHELLS.has(verb) ? scriptTexts(segment) : []).map(own),
      ...plain.map(own),
      ...(verb === 'eval' ? [inScope(evalReading(parseShell(args.join(' '), shared)), outer)] : []),
    ].flat();
    if (inner.length > 0) out.push(...withNested(inner, depth + 1, shared));
  }
  return out;
}

/**
 * `eval`'s commands, which run where the shell stands when it gets to `eval`: bash 3.2's second
 * reading of them starts from there too, not from the start of the scope `eval` sits in.
 */
function evalReading(segments: ShellSegment[]): ShellSegment[] {
  for (const segment of segments) delete segment.restart;
  return segments;
}

/** Segments put inside the scope `outer`. */
function inScope(segments: ShellSegment[], outer: readonly number[]): ShellSegment[] {
  for (const segment of segments) {
    const scope = [...outer, ...(segment.scope ?? [])];
    if (scope.length > 0) segment.scope = scope;
    if (segment.restart !== undefined) segment.restart += outer.length;
  }
  return segments;
}

/**
 * Whether a path exists, link or not. A name too long to open does not.
 *
 * @param target - An absolute path.
 */
export function pathExists(target: string): boolean {
  try {
    return lstatSync(target, { throwIfNoEntry: false }) !== undefined;
  } catch {
    return false;
  }
}

/** How to turn a word into paths. */
export interface ResolveOptions {
  /** Whether to look inside it too, for a word that isn't one path. */
  pieces: boolean;
  /**
   * The folder the word's command stands in, for a write. A write has to be sure, so it takes this
   * one folder rather than every folder the command reaches (unless a group in a pipe or the
   * background leaves which one unclear), and opens wildcards as a shell does: a `*` skips dot
   * files, and a script's `2 * 3` opens nothing. A read takes every folder and every file, because
   * matching more only asks.
   */
  writingFrom?: string;
  /**
   * For a write: the only names worth keeping when there are too many to check them all. A script's
   * words are always cut to these, so padding one with junk paths can neither hide a write nor
   * refuse it.
   */
  keep?: (found: string) => boolean;
}

/**
 * The paths a word could name, and whether the reader knows them exactly: `unclear` says why
 * not. Only a plain word is judged; a script's text (`pieces`) is another language.
 */
export interface Resolved {
  paths: string[];
  unclear?: UnclearWhy;
  /** For `unmodelled-form`, which kind of form, for counting only. */
  form?: UnmodelledForm;
  /** For `set-at-run-time`, which construct set the name, for counting only. */
  setter?: RunTimeSetter;
  /** The zsh glob qualifier that followed the word, when one did. */
  qualifier?: string;
  /** Whether the word names a path relative to where its command stands, after its variables. */
  relative?: boolean;
  /** The word as its variables spell it, before `..` is folded away, for a plain word. */
  spelled?: string[];
}

/** A command's first word that starts or ends a group, a loop or a branch. */
const GROUPS = new Set([
  '{',
  '}',
  'if',
  'fi',
  'while',
  'until',
  'for',
  'select',
  'done',
  'case',
  'esac',
]);

/** A function this command defines: `f() …` or `function f …`. */
const DEFINES = /(?:^|[\s;&|(){}])(?:function\s+([A-Za-z_][\w.-]*)|([A-Za-z_][\w.-]*)\s*\(\s*\))/g;

/** The most files one command's writes may name before it counts as unreadable. */
const MAX_WRITE_TARGETS = 1_024;

/** Programs that only take files away: a wildcard they name that matches nothing makes none. */
const REMOVERS = new Set(['rm', 'rmdir', 'unlink', 'shred', 'find']);

/**
 * The words a command may make a file at: its redirects, and every word of one that isn't a
 * {@link REMOVERS} or `git rm`/`git clean`. A wildcard there that matches nothing names itself,
 * as bash leaves it.
 */
function madeWords(segment: ShellSegment): string[] {
  const { verb, args } = commandOf(segment);
  const removes =
    REMOVERS.has(verb) || (verb === 'git' && args.some((arg) => /^(rm|clean)$/.test(arg)));
  return removes ? segment.redirects : [...segment.redirects, ...args];
}

/** Which construct set a name in a way the reader doesn't follow. */
export type RunTimeSetter =
  | 'read'
  | 'mapfile'
  | 'getopts'
  | 'unset'
  | 'let'
  | 'declare'
  | 'printf-v'
  | 'select'
  | 'loop'
  | 'append'
  | 'reassigned'
  | 'from-substitution'
  | 'from-unclear-value';

/** The setter a command is, by its name. */
function setterOf(verb: string): RunTimeSetter {
  if (verb === 'readarray') return 'mapfile';
  if (verb === 'printf') return 'printf-v';
  if (['declare', 'typeset', 'local', 'export', 'readonly'].includes(verb)) return 'declare';
  return verb as RunTimeSetter;
}

/** What a word could name, and where to look. */
export interface ReadCommand {
  /** Every command, nested ones included, each with the folder it runs in. */
  segments: { segment: ShellSegment; cwd: string; fromStart: boolean }[];
  /**
   * Turn a word into the absolute paths it could name, and say whether they are exact; `null`
   * when it opens into too much.
   *
   * @param word - The word.
   * @param options - How to read it.
   */
  resolve: (word: string, options: ResolveOptions) => Resolved | null;
}

/** The setter of the first run-time name a word uses. */
function setterIn(
  word: string,
  runTime: ReadonlyMap<string, RunTimeSetter>
): RunTimeSetter | undefined {
  for (const match of word.matchAll(/\$\{?([A-Za-z_]\w*)/g)) {
    const setter = runTime.get(match[1]!);
    if (setter) return setter;
  }
  return undefined;
}

/** Stands in for a `$` the shell keeps as written, so nothing here expands it. */
const LITERAL_DOLLAR = '\uE000';

/** A plain word with each `$` its quotes or escapes kept literal put out of reach of expansion. */
function keptLiteral(word: string, facts: WordFacts | undefined): string {
  const at = facts?.literal?.filter((one) => word[one] === '$');
  if (!at?.length) return word;
  const chars = word.split('');
  for (const one of at) chars[one] = LITERAL_DOLLAR;
  return chars.join('');
}

/**
 * Parse a command, following its `cd`s, `NAME=value`s and `for` lists.
 *
 * @param command - The command line.
 * @param where - The working folder, the home folder and the shell's starting variables.
 * @param where.cwd - The working folder.
 * @param where.home - The home folder.
 * @param where.env - The shell's starting variables.
 */
export function readCommand(
  command: string,
  where: { cwd: string; home: string; env: Readonly<Record<string, string | undefined>> }
): ReadCommand {
  const shared = parseShared();
  const parsed = withNested(parseShell(command, shared), 0, shared);
  const vars: Record<string, string | undefined> = {
    HOME: where.home,
    ...where.env,
    PWD: where.cwd,
  };
  const lists = new Map<string, string[]>();
  let work = MAX_WORK;
  const budget: WorkBudget = {
    spend: (cost) => {
      work -= cost;
      return work >= 0;
    },
  };
  // Whether each word is read exactly (`word-exactness.ts`): what the parse saw, and the names
  // the command sets in ways this doesn't follow.
  const facts = factsByWord(parsed);
  const made = new Set(parsed.flatMap(madeWords));
  // Each name the command sets in a way this doesn't follow, and which way, for counting.
  const runTime = new Map<string, RunTimeSetter>();
  // Each name given more than one exact value, and every value it was given.
  const reassigned = new Map<string, Set<string>>();
  const state = (name: string) => nameState(name, { runTime, lists, vars });
  const assigned = new Set(
    parsed.flatMap(({ words }) =>
      words.flatMap((word) => /^([A-Za-z_]\w*)\+?=/.exec(word)?.[1] ?? [])
    )
  );
  const outputs = knownOutputs(command, assigned);
  // `mktemp` makes its file in the temp folder, `/tmp` when none is set; a stand-in there names
  // the same folder, which is read only when the command never sets `TMPDIR`. An argument gets
  // its value as the command has it at that point.
  const known = (text: string) =>
    withKnownOutputs(text, vars.TMPDIR || '/tmp', (arg) => expandVariables(arg, where.home, vars));
  // Sticky: once part of the command couldn't be read, nothing about the rest can be trusted. A
  // `cd` that couldn't be opened used to mean "stayed put", which hid a write to a setup file.
  let unreadable = parsed.some((segment) => segment.unreadable);
  for (const segment of parsed) {
    const { words } = segment;
    const { verb, args } = commandOf(segment);
    for (const name of namesSetBy(verb, args)) runTime.set(name, setterOf(verb));
    const list = forList(segment, facts, state, outputs);
    if (list?.unclear) runTime.set(list.name, 'loop');
    if (list) {
      // The shell opens a list's wildcards before the loop runs: `for f in *.md; do … "$f.bak"`.
      const values: string[] = [];
      for (const value of list.values) {
        const plain = !value.includes('$') && /[*?[]/.test(value);
        const found = plain
          ? openGlob(path.resolve(where.cwd, value), { dotFiles: false }, budget)
          : [];
        if (found === null) unreadable = true;
        values.push(...(found?.length ? found : [bracedVariables(value)]));
      }
      lists.set(list.name, [...(lists.get(list.name) ?? []), ...values]);
    }
    for (const [at, word] of words.entries()) {
      const assigned = /^([A-Za-z_]\w*)(\+?)=(.*)$/s.exec(word);
      if (!assigned) continue;
      const [, name, append, raw] = assigned as unknown as [string, string, string, string];
      const stood = known(raw);
      // An argument this can't put in (a loop's name, a space) leaves the name filled at run time.
      if (stood === null) {
        runTime.set(name, 'from-substitution');
        continue;
      }
      const values = stood.map((one) => expandVariables(one, where.home, vars));
      if (values.includes(null)) {
        unreadable = true;
        continue;
      }
      const value = values[0]!;
      const before = vars[name];
      const own = shiftFacts(segment.wordFacts?.[at], name.length + append.length + 1);
      const why = wordUnclear(raw, own, state, outputs);
      const setter: RunTimeSetter | undefined = append
        ? 'append'
        : why === 'substitution'
          ? 'from-substitution'
          : why
            ? 'from-unclear-value'
            : undefined;
      if (setter) runTime.set(name, setter);
      else if (values.length > 1 || (before !== undefined && before !== value)) {
        // A name given more than one exact value, or a `$(…)` that can print more than one,
        // holds one of them at each use: it reads as the set of them, as a loop's list does.
        const earlier = reassigned.get(name) ?? (before === undefined ? [] : [before]);
        reassigned.set(name, new Set([...earlier, ...(values as string[])]));
      }
      vars[name] = append ? `${before ?? ''}${value}` : value;
    }
  }
  for (const [name, values] of reassigned) {
    if (!runTime.has(name)) lists.set(name, [...(lists.get(name) ?? []), ...values]);
  }
  // A `cd` this can't follow, or one the command redefines, leaves every relative word unclear.
  let folderUnclear = redefinesFolderMoves(command);
  // Nested `for` lists multiply, so what they would build is paid for BEFORE it is built, in bytes
  // as well as strings: 700 bytes once ran the server out of memory.
  // `unclear`: the word is refused for its own reason, so a `basename` that can't be put in is
  // left as written, not made unreadable.
  const open = (word: string, unclear = false): string[] | null => {
    // Every `$NAME` as `${NAME}`, so a list's variable is found by its whole name only.
    let opened = [bracedVariables(word)];
    if (word.includes('$')) {
      if (lists.size > MAX_FOR_LISTS) return null;
      for (const [name, values] of lists) {
        if (!word.includes(name)) continue;
        const valueBytes = values.reduce((sum, value) => sum + value.length, 0);
        const found = opened.map((one) => listUses(one, name));
        if (found.includes(null)) return null;
        let built = 0;
        let cost = 0;
        for (const [at, one] of opened.entries()) {
          const uses = found[at]!.length;
          built += uses === 0 ? 1 : values.length;
          if (uses > 0) cost += one.length * values.length + valueBytes * uses;
        }
        if (built > MAX_PIECES || !budget.spend(cost)) return null;
        opened = opened.flatMap((one, at) => {
          const uses = found[at]!;
          return uses.length === 0 ? [one] : values.map((value) => withListValue(one, uses, value));
        });
      }
    }
    const results: string[] = [];
    for (const one of opened) {
      const braces = expandBraces(one);
      if (braces === null) return null;
      for (const piece of braces) {
        if (!budget.spend(piece.length)) return null;
        const stood = known(piece) ?? (unclear ? [piece] : null);
        if (stood === null) return null;
        for (const spelling of stood) {
          // Where the command stands is a relative path, so it follows the `cd`s below.
          const named = expandVariables(
            spelling.replace(/(\$\(pwd\)|\$PWD|\$\{PWD\})\/?/g, './'),
            where.home,
            vars
          );
          if (named === null) return null;
          results.push(named);
        }
      }
    }
    return results;
  };
  // Every folder a `cd` reaches counts for every named word: a subshell's `cd` ends early, and
  // asking about a path it didn't reach costs less than missing one it did.
  const cwds = new Set([where.cwd]);
  let current = where.cwd;
  // Whether where a command stands still rests on where the call started: until a `cd` to an
  // absolute place, or home, it does; `cd -`, `popd` and `pushd` with no folder go back to it.
  let fromStart = true;
  // A `cd` in a subshell, a `$(…)` or another shell ends with it: leaving one goes back to where
  // the command stood when it went in.
  const scopes: { id: number; current: string; fromStart: boolean }[] = [];
  const enter = ({ scope = [], restart }: ShellSegment): void => {
    let kept = 0;
    while (kept < scopes.length && scopes[kept]!.id === scope[kept]) kept += 1;
    if (scopes.length > kept) ({ current, fromStart } = scopes[kept]!);
    scopes.length = kept;
    for (const id of scope.slice(kept)) {
      scopes.push({ id, current, fromStart });
      // Bash 3.2's second reading of a text starts where that text started.
      if (scopes.length - 1 !== restart) continue;
      const start = scopes[restart - 1] ?? { current: where.cwd, fromStart: true };
      ({ current, fromStart } = start);
    }
  };
  // A group, loop or function in a pipe or the background runs in a subshell this doesn't single
  // out: then a write counts from every folder a `cd` reached.
  const fed = new Set(parsed.map((segment) => segment.pipedFrom));
  const functions = new Set([...command.matchAll(DEFINES)].map((found) => found[1] ?? found[2]));
  const loose = parsed.some(
    (segment) =>
      (segment.pipedFrom || segment.background || fed.has(segment)) &&
      (GROUPS.has(segment.words[0] ?? '') || functions.has(commandOf(segment).verb))
  );
  let targets = MAX_WRITE_TARGETS;
  const segments = parsed.map((segment) => {
    enter(segment);
    const { verb, args } = commandOf(segment);
    // The last command of a pipeline runs in a subshell in bash and in this shell in zsh.
    if (segment.pipedFrom && ['cd', 'pushd', 'popd'].includes(verb)) unreadable = true;
    // Past the cap the command is unreadable anyway, and each `cd` here makes a longer path.
    if (cwds.size > MAX_CWDS) return { segment, cwd: current, fromStart };
    folderUnclear ||= movesUnclearly(verb, args, vars.CDPATH !== undefined);
    // `cd -`, `popd` and the stack moves go back to where the call started, or past it.
    if (movesUnclearly(verb, args, false)) fromStart = true;
    if (verb === 'cd' || verb === 'pushd') {
      const target = args.find((arg) => !arg.startsWith('-'));
      const opened = target === undefined ? [where.home] : open(target);
      if (opened === null) unreadable = true;
      else current = path.resolve(current, opened[0] ?? '');
      if (!movesUnclearly(verb, args, false) && opened && path.isAbsolute(opened[0] ?? '')) {
        fromStart = false;
      }
      cwds.add(current);
      if (
        target !== undefined &&
        (opened?.length !== 1 || wordUnclear(target, facts.get(target), state, outputs))
      ) {
        folderUnclear = true;
      }
    }
    // `git -C <folder>` stands there for this one command.
    const gitFolder = verb === 'git' && args[0] === '-C' ? args[1] : undefined;
    if (gitFolder === undefined) return { segment, cwd: current, fromStart };
    const opened = open(gitFolder);
    if (opened === null) unreadable = true;
    folderUnclear ||= !!wordUnclear(gitFolder, facts.get(gitFolder), state, outputs);
    const cwd = path.resolve(current, opened?.[0] ?? '');
    cwds.add(cwd);
    return { segment, cwd, fromStart: fromStart && !path.isAbsolute(opened?.[0] ?? '') };
  });
  /** The paths a filled word's own text names, each piece apart, marked as a substitution. */
  const filledPaths = (
    word: string,
    options: ResolveOptions,
    unclear: UnclearWhy | undefined
  ): Resolved | null => {
    const paths: string[] = [];
    for (const part of word.split(FILLED).filter(Boolean)) {
      const found = resolve(part, options);
      if (found === null) return null;
      paths.push(...found.paths);
    }
    return { paths, unclear: unclear ?? 'substitution' };
  };
  const resolve = (
    word: string,
    { pieces, writingFrom, keep }: ResolveOptions
  ): Resolved | null => {
    if (unreadable || cwds.size > MAX_CWDS) return null;
    // A script's text is another language; only a plain word is judged.
    const own = pieces ? undefined : facts.get(word);
    let unclear = pieces ? undefined : wordUnclear(word, own, state, outputs);
    let relative = false;
    const spelled: string[] = [];
    // An empty word names no path. One a `$(…)` fills names one this can't tell.
    // A word a `$(…)` fills names what its own text names, and more this can't tell.
    if (word.includes(FILLED)) return filledPaths(word, { pieces, writingFrom, keep }, unclear);
    if (word === '') return { paths: [], ...(unclear ? { unclear } : {}) };
    const words = open(keptLiteral(word, own), unclear !== undefined);
    if (words === null) return null;
    const results = new Set<string>();
    for (const opened of words) {
      for (const piece of pieces ? pathPieces(opened) : [opened]) {
        if (writingFrom && pieces && keep && !keep(piece)) continue;
        if (piece.length > MAX_PATH_PIECE) {
          // Too long to open as written, but a wildcard can open it into a real name:
          // `hos[ttt…1,100…].key` printed the file. Only plain text this long names nothing.
          // A written word that could name a setup file too: `mkdir -p` walks folder by folder.
          if (/[*?[]/.test(piece) || keep?.(piece)) return null;
          continue;
        }
        // Again per piece: `--file=~/x` and a script's `'~/x'` start with `~` only here.
        const named = expandVariables(piece, where.home, vars)?.replaceAll(LITERAL_DOLLAR, '$');
        if (named === undefined) return null;
        if (!pieces && !path.isAbsolute(named)) relative = true;
        if (!pieces) spelled.push(named);
        if (!pieces && folderUnclear && !unclear && !path.isAbsolute(named)) {
          unclear = 'unclear-folder';
        }
        const folders = !writingFrom
          ? cwds
          : loose
            ? new Set([writingFrom, ...cwds])
            : [writingFrom];
        for (const cwd of folders) {
          if (!budget.spend(PATH_COST + named.length)) return null;
          if (writingFrom && --targets < 0) return null;
          results.add(path.resolve(cwd, named));
        }
      }
    }
    if (results.size > MAX_PIECES) return null;
    const all: string[] = [];
    for (const result of results) {
      if (writingFrom && pieces) {
        all.push(result);
        continue;
      }
      const globbing = { dotFiles: !writingFrom, ...(keep ? { keep } : {}) };
      const globbed = openGlob(result, globbing, budget);
      if (globbed === null) return null;
      // A written-to wildcard that matches nothing names the word as it stands, as bash does:
      // `touch`, `tee` and `cp` make that file, as a redirect does.
      all.push(...(globbed.length || !writingFrom || !made.has(word) ? globbed : [result]));
    }
    const form = unclear === 'unmodelled-form' ? unmodelledForm(word, own) : undefined;
    const setter = unclear === 'set-at-run-time' ? setterIn(word, runTime) : undefined;
    return {
      paths: all,
      ...(unclear ? { unclear } : {}),
      ...(form ? { form } : {}),
      ...(setter ? { setter } : {}),
      ...(own?.qualifier !== undefined ? { qualifier: own.qualifier } : {}),
      ...(relative ? { relative } : {}),
      ...(spelled.length ? { spelled } : {}),
    };
  };
  return { segments, resolve };
}
