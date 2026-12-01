/**
 * What a shell command does, read from its text (DOR-3300): whether it writes an agent's setup
 * files, and whether it reaches a protected read. Plain functions of a command and its folders.
 *
 * This reads text an agent chose, so it runs in the guard's own process (`guard-child.ts`), never
 * in the server. The caps here are for a plain answer, not for safety: rounds of review kept finding
 * shapes past them, up to 75 s and out of memory on about 260 KB. Those are the child's timer and
 * heap limit to end, and ending the child refuses the command.
 *
 * @module services/runtimes/claude-code/shell-guard/shell-check
 */
import { readdirSync, statSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import {
  AGENT_HOME_SELF_GRANT_PATHS,
  DESKTOP_APP_DATA_FOLDERS,
  PROTECTED_PATHS,
  type ProtectedPath,
} from '../../../core/protected-paths/protected-paths.js';
import { realLocation } from '../tool-gate/held-turn-reads.js';
import { cookieStoreRules, namesCookieStore, writesCookieStore } from './cookie-store-writes.js';
import { protectedWrites } from './protected-writes.js';
import { NO_START, startingFolder } from './call-folder.js';
import {
  commandOf,
  INTERPRETERS,
  pathExists,
  readCommand,
  scriptTexts,
  SHELLS,
} from './shell-command.js';
import type { ShellSegment } from './shell-words.js';
import type { ShellWriteVerdict } from './verdict.js';
import type { UnclearWhy } from './word-exactness.js';

/**
 * The desktop app's data folders as a command's text names them, from the app-data folder down
 * (`Application Support/DorkOS`), so a command that builds the rest some other way still matches.
 */
const DESKTOP_FOLDER_TEXT = new RegExp(
  `(?:${[...new Set(DESKTOP_APP_DATA_FOLDERS.map((folder) => folder.replace(/^Library\//, '')))]
    .map((name) => name.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|')})(?![a-z0-9_.-])`
);

/**
 * Whether a command's text names one of the desktop app's data folders, in any case and with any
 * quoting or escaped spaces (DOR-3613). It holds the person's sign-in and nothing an agent needs,
 * so asking on a mere mention costs little, and it catches a command that reaches the folder in a
 * way the path reading misses.
 */
function namesDesktopAppData(command: string): boolean {
  const text = command
    .replace(/\\ /g, ' ')
    .replace(/['"`]/g, '')
    .replace(/\\/g, '/')
    .replace(/\/+/g, '/')
    .toLowerCase();
  return DESKTOP_FOLDER_TEXT.test(text);
}

/** A command this long is not read at all, and is refused. */
const MAX_COMMAND = 256 * 1024;
/** Past this much script, a script counts as writing without a slow search for how. */
const MAX_SCRIPT_SCAN = 16 * 1024;
/** The most paths one command may name before it counts as unreadable. */
const MAX_CHECKED = 5_000;
/** A tree search looks at this many entries, for this long, before it counts as protected. */
const MAX_TREE_ENTRIES = 50_000;
const MAX_TREE_MS = 1_500;
/** Folders a tree search does not walk: packages and git objects, not an agent's secrets. */
const UNWALKED = new Set(['node_modules', '.git']);

/** Grep's recursive flags. */
const GREP_RECURSIVE =
  /^(-[A-Za-z]*[rR][A-Za-z]*|--recursive|--dereference-recursive|--directories=recurse)$/;
/** Commands that search a tree when asked to, and the flags that ask. */
const RECURSIVE_WHEN: Readonly<Record<string, RegExp>> = {
  grep: GREP_RECURSIVE,
  egrep: GREP_RECURSIVE,
  fgrep: GREP_RECURSIVE,
  find: /^-(exec|execdir|ok|okdir)$/,
  cp: /^(-[A-Za-z]*[rRa][A-Za-z]*|--recursive|--archive)$/,
  scp: /^-[A-Za-z]*r[A-Za-z]*$/,
};
/** Commands that always read a whole tree. */
const ALWAYS_RECURSIVE = new Set(['rg', 'ag', 'ack', 'tar', 'zip', 'rsync']);
/** Commands whose first operand is a pattern, and that search here when no folder is named. */
const SEARCHERS = new Set(['grep', 'egrep', 'fgrep', 'rg', 'ag', 'ack']);
/** Flags that say the pattern is not the first operand. */
const PATTERN_FLAG = /^(-[A-Za-z]*[ef]|--regexp(=.*)?|--file(=.*)?)$/;
/** `rg`, `ag` and `ack` skip hidden files unless a flag like one of these says otherwise. */
const SEES_HIDDEN = /^(-[A-Za-z.]*[u.a][A-Za-z.]*|--hidden|--all-types|--unrestricted)$/;

/** Commands that change every file they name. */
const WRITERS = new Set([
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
/** Commands that write only to their last operand, or to the folder a flag names. */
const COPIERS = new Set(['cp', 'rsync', 'install', 'scp']);
/** The flags that name where a command writes. */
const OUTPUT_FLAGS: Readonly<Record<string, readonly string[]>> = {
  cp: ['-t', '--target-directory'],
  tar: ['-C', '--directory'],
  unzip: ['-d'],
  curl: ['-o', '--output'],
  wget: ['-O', '--output-document'],
};
/** The `git` subcommands that rewrite files in the working tree. */
const GIT_WRITERS = new Set(['checkout', 'restore', 'mv', 'rm', 'apply', 'clean']);
/**
 * Calls in a script that write files. Without one, a named path is only a mention. Named narrowly:
 * a hard refusal has no way past it, and `.replace(` or `stdout.write(` writes no file.
 */
const SCRIPT_WRITES =
  /(?<!stdout|stderr)\.write\(|\b(write_text|write_bytes|writeFile\w*|appendFile\w*|copyFile\w*|unlink\w*|rename\w*|rmdir\w*|rmSync|rmtree|mkdir\w*|truncate\w*|symlink\w*|os\.remove|fs\.rm|shutil\.\w+)\b|\bopen\s*\([^)]*['"][rbt]*[wax+][rwaxbt+]*['"]/;

/** A path rule: a compiled test below a fixed folder. */
interface RootRule {
  base: string;
  test: RegExp;
  /** The part of the rule's path before any wildcard, for telling which trees can hold a match. */
  fixed: string;
}

/** The folders a launch's protected paths are measured from. */
export interface ShellGuardRoots {
  /** The turn's working folder. */
  cwd: string;
  /**
   * The folder this call really starts in, which relative words are measured from: Claude Code's
   * shell keeps a `cd` from one call to the next, and OpenCode's takes a `workdir`. Left out, the
   * turn's folder. `null` when the runtime couldn't say: a write to a relative path then can't be
   * read, and reads and absolute paths go on as normal.
   */
  start?: string | null;
  /** DorkOS's data folder. */
  dorkHome: string;
  /** The person's home folder. */
  home: string;
  /** Every Claude Code account folder DorkOS knows of. */
  accounts: readonly string[];
  /** The variables the command's shell starts with. */
  env: Readonly<Record<string, string | undefined>>;
  /** Every registered agent's home, read per call so a new agent is covered. */
  agentHomes: () => readonly string[];
  /** The agent home a person opened to its own agent, whose setup it may change. */
  openHome?: string;
  /**
   * Whether the command runs at Full, its ceilings applied. A Full agent may write a browser
   * sign-in store and save a sign-in (DOR-4136, left to DOR-4102). Absent counts as below Full.
   */
  full?: boolean;
  /**
   * Whether every write on the protected-files list is refused too (`protected-writes.ts`), for a
   * runtime with no other stop on its shell: OpenCode and Doe (DOR-4522).
   */
  protectedWrites?: boolean;
  /**
   * Whether a write the check can't read exactly is refused as `unclear` (DOR-5469). Off until
   * Security and the architect turn it on: the check then reads only what it read before.
   */
  unclearRefuses?: boolean;
  /** The shell that runs the command, recorded per launch; left out, it is unknown (Z1). */
  shell?: 'bash' | 'zsh' | 'sh' | 'unknown';
}

/** A shared path's name as a regex body: `*` stays inside one name. */
function nameBody(entry: Pick<ProtectedPath, 'path' | 'kind'>): string {
  const escaped = entry.path
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('[^/]*');
  return `${escaped}${entry.kind === 'folder' ? '(?:/.*)?' : ''}`;
}

/** The read entries named at any depth, wherever they sit, as one test. */
const ANY_DEPTH_READS = new RegExp(
  `(?:^|/)(?:${PROTECTED_PATHS.filter(
    (entry) => entry.deny === 'read' && (entry.root === 'anywhere' || entry.root === 'agent-folder')
  )
    .map(nameBody)
    .join('|')})$`,
  'i'
);

/** A folder's spellings: as given and where it really is. */
function spellings(folder: string): string[] {
  const resolved = path.resolve(folder);
  return [...new Set([resolved, realLocation(resolved)])];
}

/** Whether `child` is `parent` or below it. */
function within(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

/** The read entries measured from a fixed folder, compiled for this launch. */
function fixedReadRules(roots: ShellGuardRoots): RootRule[] {
  return PROTECTED_PATHS.filter((entry) => entry.deny === 'read').flatMap((entry) => {
    const bases =
      entry.root === 'data'
        ? [roots.dorkHome]
        : entry.root === 'home'
          ? [roots.home]
          : entry.root === 'account'
            ? roots.accounts
            : [];
    const literal = entry.path.split('/').filter((part, i, all) => {
      return !all.slice(0, i + 1).some((one) => one.includes('*'));
    });
    return bases.flatMap(spellings).map((base) => ({
      base,
      test: new RegExp(`^${nameBody(entry)}$`, 'i'),
      fixed: path.join(base, ...literal),
    }));
  });
}

/** Whether `target` falls under a rule. */
function underRule(target: string, rule: RootRule): boolean {
  if (!within(rule.base, target)) return false;
  return rule.test.test(path.relative(rule.base, target));
}

/**
 * Whether a resolved path, as named or where it really is, is a protected read. A path that isn't
 * there can't be read: it is a pattern, a word in a message or a `jq` key, so nobody is asked.
 */
function isProtectedRead(target: string, rules: readonly RootRule[]): boolean {
  if (!pathExists(target)) return false;
  const named = (candidate: string): boolean =>
    ANY_DEPTH_READS.test(candidate) || rules.some((rule) => underRule(candidate, rule));
  return named(target) || named(realLocation(target));
}

/** Whether a word names a folder, as any spelling the command reaches. */
function isFolder(target: string): boolean {
  try {
    return statSync(target).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Whether searching a tree reaches a protected read: a fixed one in it, a name at any depth, or a
 * link to one. Follows linked folders, as `grep -R` and `rg -L` do. Walks without blocking the
 * server, and a tree too big to finish counts as yes.
 */
async function treeReachesRead(
  folder: string,
  rules: readonly RootRule[],
  hidden: boolean,
  deadline: number
): Promise<boolean> {
  const inTree = rules.filter((rule) => within(folder, rule.fixed) || within(rule.fixed, folder));
  const pending = [folder];
  const seen = new Set<string>();
  let entries = 0;
  while (pending.length > 0) {
    if (Date.now() > deadline) return true;
    const current = pending.pop()!;
    const real = realLocation(current);
    if (seen.has(real)) continue;
    seen.add(real);
    let listed;
    try {
      listed = await readdir(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of listed) {
      if (!hidden && entry.name.startsWith('.')) continue;
      if (++entries > MAX_TREE_ENTRIES) return true;
      const full = path.join(current, entry.name);
      if (entry.isSymbolicLink()) {
        if (isProtectedRead(full, rules)) return true;
        if (isFolder(full) && !UNWALKED.has(entry.name)) pending.push(realLocation(full));
      } else if (ANY_DEPTH_READS.test(full) || inTree.some((rule) => underRule(full, rule))) {
        return true;
      } else if (entry.isDirectory() && !UNWALKED.has(entry.name)) {
        pending.push(full);
      }
    }
  }
  return false;
}

/** Whether a command searches a whole tree, given the line it is part of. */
function isRecursive(verb: string, args: readonly string[], line: string): boolean {
  if (ALWAYS_RECURSIVE.has(verb)) return true;
  // `find x | xargs cat` and `cat $(find x)`: find names the files, and the other command reads.
  if (verb === 'find' && /\bxargs\b|\$\(\s*find\b|`\s*find\b/.test(line)) return true;
  if (verb === 'git') return args.includes('grep') && args.includes('--no-index');
  if (args.some((arg) => RECURSIVE_WHEN[verb]?.test(arg))) return true;
  return SEARCHERS.has(verb) && args.some((arg, i) => arg === 'recurse' && args[i - 1] === '-d');
}

/** The words a command would search, leaving out a searcher's pattern. */
function searchedWords(verb: string, args: readonly string[]): string[] {
  const operands = args.filter((arg) => !arg.startsWith('-'));
  if (!SEARCHERS.has(verb)) return operands;
  return args.some((arg) => PATTERN_FLAG.test(arg)) ? operands : operands.slice(1);
}

/**
 * Whether a command reaches a protected read, by naming it or by searching a folder above it.
 * On any doubt the answer is yes: a person is asked.
 *
 * @param command - The command line.
 * @param roots - This launch's folders.
 */
export async function commandReachesProtectedRead(
  command: string,
  roots: ShellGuardRoots
): Promise<boolean> {
  if (command.length > MAX_COMMAND) return true;
  if (namesDesktopAppData(command)) return true;
  // One allowance for the whole command, however many searches it chains.
  const deadline = Date.now() + MAX_TREE_MS;
  const rules = fixedReadRules(roots);
  const { segments, resolve } = readCommand(command, startingFolder(roots));
  const checked = new Set<string>();
  for (const { segment, cwd } of segments) {
    const { verb, args } = commandOf(segment);
    const scripted = INTERPRETERS.has(verb);
    // A word with spaces is a message or a script, or one path with spaces in it. Only a program
    // that runs it, or a `$(…)` inside it, makes its inner words paths: a commit message that
    // mentions `deploy.pem` reads nothing.
    const words: [string, boolean][] = [...segment.words, ...segment.redirects].map((word) => [
      word,
      scripted || !/\s/.test(word) || /\$\(|`/.test(word),
    ]);
    for (const script of scriptTexts(segment)) words.push([script, true]);
    for (const [word, pieces] of words) {
      const paths = resolve(word, { pieces })?.paths ?? null;
      if (paths === null) return true;
      for (const target of paths) {
        if (checked.has(target)) continue;
        checked.add(target);
        if (checked.size > MAX_CHECKED) return true;
        if (isProtectedRead(target, rules)) return true;
      }
    }
    if (!isRecursive(verb, args, command)) continue;
    const skipsHidden = verb === 'rg' || verb === 'ag' || verb === 'ack';
    const hidden = !skipsHidden || args.some((arg) => SEES_HIDDEN.test(arg));
    const named: string[] = [];
    for (const word of searchedWords(verb, args)) {
      // A word too much to open used to vanish, sending the search to the wrong folder.
      const paths = resolve(word, { pieces: false })?.paths ?? null;
      if (paths === null) return true;
      named.push(...paths);
    }
    const folders = named.filter(isFolder);
    // A searcher naming nothing that exists searches where it stands (`grep -r -A 1 x` has `1` for
    // a pattern as far as this can tell). Naming a real file means no tree.
    const here =
      (SEARCHERS.has(verb) && !named.some(pathExists)) || (verb === 'git' && folders.length === 0);
    for (const folder of here ? [cwd] : folders) {
      if (await treeReachesRead(realLocation(folder), rules, hidden, deadline)) return true;
    }
  }
  return false;
}

/** Whether a command is DorkOS's own CLI saving or rewriting the agent browser's session. */
function savesBrowserSession(segment: ShellSegment): boolean {
  const { verb, args } = commandOf(segment);
  const words =
    verb === 'npx' || verb === 'pnpm' || verb === 'bunx'
      ? args.filter((a) => !a.startsWith('-'))
      : [verb, ...args];
  const at = words.findIndex((word) => /^dorkos(@.*)?$/.test(path.basename(word)));
  if (at === -1) return false;
  const rest = words.slice(at + 1).filter((word) => !word.startsWith('-'));
  return rest[0] === 'browser' && (rest[1] === 'login' || rest[1] === 'forget');
}

/** The setup paths below one agent home. */
const SETUP = new RegExp(
  `^(?:${[...AGENT_HOME_SELF_GRANT_PATHS, { path: '.claude', kind: 'folder' as const }]
    .map(nameBody)
    .join('|')})$`,
  'i'
);
/** Whether a name could be a setup path at all: a quick cut before any path is worked out. */
export function namesSetup(name: string): boolean {
  return /\.claude|\.agents|\.mcp\.json|agent\.json/i.test(name);
}
/** What stays a person's even in a home opened to its own agent (`own-folder-open.ts`). */
const OPEN_HOME_KEEPS = /^\.dork\/agent\.json$/i;

/** A word a command writes to. */
export interface WrittenWord {
  word: string;
  /** Whether it removes the whole folder it names, and so every home inside it. */
  whole: boolean;
  /** Whether to look inside the word, for a script's named paths. */
  pieces: boolean;
  /** For a copy or a move: what lands in the word, when it is a folder. */
  sources?: readonly string[];
  /**
   * Whether the command takes the whole of it away, as a move does its source and `git rm -r`
   * what it names: with the protected-files list on, it counts as a whole removal (DOR-5249).
   */
  takes?: boolean;
}

/** The folders a `find` starts in, past the options that may come before them. */
function findStarts(args: readonly string[]): string[] {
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
function findDeletes(args: readonly string[]): boolean {
  const execAt = args.findIndex((arg) => /^-(exec|execdir|ok|okdir)$/.test(arg));
  const execVerb = execAt === -1 ? '' : path.basename(args[execAt + 1] ?? '');
  return args.includes('-delete') || WRITERS.has(execVerb) || INTERPRETERS.has(execVerb);
}

/** The words of a `find` that would change files: its starting folders and what it looks for. */
function findTargets(args: readonly string[]): string[] {
  if (!findDeletes(args)) return [];
  const starts = findStarts(args);
  const names = args.filter((_, i) => /^-i?name$/.test(args[i - 1] ?? ''));
  return [...starts, ...starts.flatMap((start) => names.map((name) => `${start}/${name}`))];
}

/** What a `mv` takes from where it is: every operand but where it lands, the last or `-t`'s. */
function moveSources(args: readonly string[]): string[] {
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

/**
 * The words of a command that it would write to.
 *
 * @param segment - One command.
 * @param previous - The command before it, which feeds an `xargs`.
 */
export function writtenWords(segment: ShellSegment, previous?: ShellSegment): WrittenWord[] {
  const { verb, args, viaXargs } = commandOf(segment);
  const plain = (word: string, whole = false): WrittenWord => ({ word, whole, pieces: false });
  const operands = args.filter((arg) => !arg.startsWith('-'));
  const recursive = args.some((arg) => /^(-[A-Za-z]*[rR][A-Za-z]*|--recursive)$/.test(arg));
  const written: WrittenWord[] = segment.redirects.map((word) => plain(word));
  if (WRITERS.has(verb)) {
    written.push(...operands.map((word) => plain(word, verb === 'rm' && recursive)));
    // `echo x | xargs rm`: the names come down the pipe; `rm -r` takes each whole (DOR-5252).
    const piped = verb === 'rm' && recursive;
    if (viaXargs && previous)
      written.push(...previous.words.map((w) => ({ ...plain(w), takes: piped })));
  }
  if (COPIERS.has(verb) || verb === 'mv') {
    const last = operands.at(-1);
    if (last !== undefined) written.push({ ...plain(last), sources: operands.slice(0, -1) });
  }
  if (verb === 'mv') {
    const moved = moveSources(args);
    for (const word of new Set([...operands.slice(0, -1), ...moved])) {
      written.push({ ...plain(word), takes: moved.includes(word) });
    }
  }
  if (verb === 'find') {
    written.push(...findTargets(args).map((word) => plain(word)));
    // A delete or a writing `-exec` can take anything below each folder it starts in, `.`
    // when it names none.
    const starts = findStarts(args);
    if (findDeletes(args)) {
      written.push(...(starts.length ? starts : ['.']).map((w) => ({ ...plain(w), takes: true })));
    }
  }
  if (verb === 'rsync') {
    // `--delete` takes from where it lands, `--remove-source-files` from what it copies.
    const landing = operands.slice(-1);
    const taken = [
      ...(args.some((arg) => arg.startsWith('--delete') || arg === '--del') ? landing : []),
      ...(args.some((arg) => /^--remove-(source|sent)-files$/.test(arg))
        ? operands.slice(0, -1)
        : []),
    ];
    written.push(...taken.map((word) => ({ ...plain(word), takes: true })));
  }
  const inPlace = /^(-[A-Za-z]*i[A-Za-z]*|--in-place(=.*)?)$/;
  if ((verb === 'sed' || verb === 'perl') && args.some((arg) => inPlace.test(arg))) {
    written.push(...operands.map((word) => plain(word)));
  }
  if (verb === 'dd') {
    for (const arg of args) if (arg.startsWith('of=')) written.push(plain(arg.slice(3)));
  }
  if (verb === 'patch') written.push(...operands.map((word) => plain(word)));
  // A database tool can write the file it opens, so its file counts as written: a cookie store
  // takes a planted row as easily as a copied file (DOR-4136).
  if (verb === 'sqlite3' && operands[0] !== undefined) written.push(plain(operands[0]));
  if (verb === 'git') {
    const rest = args[0] === '-C' ? args.slice(2) : args;
    const sub = rest.find((arg, i) => !arg.startsWith('-') && !/^-c$/.test(rest[i - 1] ?? ''));
    const indexOnly =
      rest.some((arg) => /^(--staged|-S|--cached)$/.test(arg)) &&
      !rest.some((arg) => /^(--worktree|-W)$/.test(arg));
    if (sub !== undefined && GIT_WRITERS.has(sub) && !indexOnly) {
      const words = rest.filter((arg) => !arg.startsWith('-'));
      // `git clean` takes from the folders it names, or the working folder (DOR-5252).
      const cleaned = words.length > 1 ? words.slice(1) : ['.'];
      const taken =
        sub === 'mv'
          ? words.slice(1, -1)
          : sub === 'rm' && recursive
            ? words.slice(1)
            : sub === 'clean'
              ? cleaned
              : [];
      if (sub === 'clean' && words.length === 1) words.push('.');
      written.push(...words.map((word) => ({ ...plain(word), takes: taken.includes(word) })));
    }
  }
  const outputFlags = OUTPUT_FLAGS[verb] ?? [];
  args.forEach((arg, i) => {
    if (outputFlags.includes(args[i - 1] ?? '')) written.push(plain(arg));
    for (const flag of outputFlags) {
      if (arg.startsWith(`${flag}=`)) written.push(plain(arg.slice(flag.length + 1)));
    }
  });
  // A shell's script was already read as commands of its own, so only other programs' scripts.
  if (!SHELLS.has(verb)) {
    for (const script of scriptTexts(segment)) {
      if (script.length > MAX_SCRIPT_SCAN || SCRIPT_WRITES.test(script)) {
        written.push({ word: script, whole: false, pieces: true });
      }
    }
  }
  return written;
}

/** What a copy of `source` puts in a folder: its name, or for `dir/` and `dir/.` what it holds. */
function namesLanding(source: string, word: string): string[] {
  if (!word.endsWith('/') && !word.endsWith('/.')) return [path.basename(source)];
  try {
    return readdirSync(source);
  } catch {
    return [];
  }
}

/**
 * What a command does to agents' setup files: `writes` when it plainly writes one, `unreadable`
 * when it is too long, or opens into too much, to tell, and `none` otherwise. Reads and mentions
 * don't count: `cat` of one, a commit message naming one, or a script that only opens one to read
 * it, is fine.
 *
 * `unreadable` is refused like `writes` (Security, #3487): a limit that read as "writes nothing"
 * would let padding hide a write, and only a command nobody types reaches one.
 *
 * @param command - The command line.
 * @param roots - This launch's folders.
 */
export function shellWriteVerdict(command: string, roots: ShellGuardRoots): ShellWriteVerdict {
  if (command.length > MAX_COMMAND) return 'unreadable';
  const full = roots.full === true;
  const cookieStores = cookieStoreRules(roots, spellings, full);
  const open = roots.openHome ? spellings(roots.openHome) : [];
  const homes = roots.agentHomes().flatMap(spellings);
  const agentsFolders = spellings(path.join(roots.dorkHome, 'agents'));
  const listed = protectedWrites(roots, spellings);
  /** Whether a home's own setup is touched by a write to `target`. */
  const inHome = (home: string, target: string, whole: boolean): boolean => {
    if (whole && within(target, home)) return true;
    if (!within(home, target)) return false;
    const relative = path.relative(home, target).split(path.sep).join('/');
    return (open.includes(home) ? OPEN_HOME_KEEPS : SETUP).test(relative);
  };
  // What the command's earlier steps changed, for a path the disk can't resolve yet.
  const earlier = { changed: [] as string[], folderMoved: false };
  const reaches = (target: string, whole: boolean): boolean => {
    if (homes.some((home) => inHome(home, target, whole))) return true;
    // A browser sign-in store: a planted cookie starts every later agent browser signed in.
    if (writesCookieStore(target, whole, cookieStores)) return true;
    if (listed?.reachesAfter(target, whole, earlier)) return true;
    // A home the registry hasn't noticed yet is still a home.
    return agentsFolders.some((agents) => {
      if (!within(agents, target) || target === agents) return whole && within(target, agents);
      const owner = path.relative(agents, target).split(path.sep)[0]!;
      return inHome(path.join(agents, owner), target, whole);
    });
  };
  const { segments, resolve } = readCommand(command, startingFolder(roots, true));
  // Below Full, a command that writes anything and names the desktop app's data folder in any
  // spelling is refused outright: nothing an agent needs lives there (DOR-4136).
  const namesDesktop = !full && namesDesktopAppData(command);
  const guarded = (name: string): boolean => namesSetup(name) || namesCookieStore(name);
  for (const [index, { segment, cwd }] of segments.entries()) {
    const written = writtenWords(segment, segments[index - 1]?.segment);
    earlier.folderMoved ||= ['cd', 'pushd', 'popd'].includes(commandOf(segment).verb);
    if (namesDesktop && written.length > 0) return 'writes';
    // `dorkos browser login` saves the session every agent browser starts from, and `forget`
    // rewrites it: a person's commands, and a Full agent's, never one below Full (DOR-4136).
    if (!full && savesBrowserSession(segment)) return 'writes';
    for (const { word, whole: removes, pieces, sources, takes } of written) {
      // With the list on, what a move or `git rm -r` takes counts as a whole removal (DOR-5249).
      const whole = removes || (takes === true && listed !== null);
      // Removing a whole folder can reach a home by any name, so nothing narrows that one.
      const keep = (name: string) => guarded(name) || listed?.mayName(name, cwd) === true;
      const options = { pieces, writingFrom: cwd, ...(whole ? {} : { keep }) };
      const targets = resolve(word, options)?.paths ?? null;
      if (targets === null) return 'unreadable';
      // A relative target of a call whose folder isn't known names no folder this can check.
      if (roots.start === null && targets.some((one) => one.includes(NO_START))) {
        return 'unreadable';
      }
      for (const target of targets) {
        if (reaches(target, whole) || reaches(realLocation(target), whole)) return 'writes';
        earlier.changed.push(target);
        if (!sources || !isFolder(target)) continue;
        for (const source of sources) {
          const from = resolve(source, { pieces: false, writingFrom: cwd })?.paths ?? null;
          if (from === null) return 'unreadable';
          for (const one of from) {
            for (const name of namesLanding(one, source)) {
              if (reaches(path.join(target, name), false)) return 'writes';
            }
          }
        }
      }
    }
  }
  return 'none';
}

/**
 * Whether a command writes an agent's setup files, or is too much to tell.
 *
 * @param command - The command line.
 * @param roots - This launch's folders.
 */
export function commandWritesAgentSetup(command: string, roots: ShellGuardRoots): boolean {
  return shellWriteVerdict(command, roots) !== 'none';
}

/** What the check found: whether the command writes setup files, and whether it reaches a secret. */
export interface ShellCheckAnswer {
  write: ShellWriteVerdict;
  /** Always `false` when the read side was not asked for. */
  reaches: boolean;
  /** For `unclear`: why a write target can't be read exactly (`refusal-words.ts`). */
  why?: UnclearWhy;
  /** What a refused write is about, when its words say more: DorkOS's own database. */
  about?: 'database';
}

/**
 * The whole check on one command. A write check that throws counts as unreadable, which refuses
 * (Security, #3487), and a read check that throws counts as reaching, which asks.
 *
 * @param command - The command line.
 * @param roots - This launch's folders.
 * @param reads - Whether to check reads too: at Full nothing changes for them.
 */
export async function checkShellCommand(
  command: string,
  roots: ShellGuardRoots,
  reads: boolean
): Promise<ShellCheckAnswer> {
  let write: ShellCheckAnswer['write'];
  try {
    write = shellWriteVerdict(command, roots);
  } catch {
    write = 'unreadable';
  }
  if (write !== 'none' || !reads) return { write, reaches: false };
  try {
    return { write, reaches: await commandReachesProtectedRead(command, roots) };
  } catch {
    return { write, reaches: true };
  }
}
