/**
 * A file read by a chat a person cleared of its launcher's carried mark (spec `fewer-asks` item
 * 12, Security's file-laundering Must): a file that changed since the launcher first took outside
 * words may hold the launcher's words, so the read carries the launcher's sources. The launcher
 * could otherwise write what it read into a file and have the clean chat read it back.
 *
 * Every local read counts, wherever it is (the chat's own folder, its working folder, any
 * project): a file read or edit checks its file; a search, a file listing or a shell command
 * checks its root and every path the command spells, by a walk with a budget that follows links.
 * The files a runtime or DorkOS loads into a turn on its own are checked as each turn starts
 * ({@link instructionFilesChangedSince}). Fails closed: an input that cannot be read, a path built
 * when the command runs, a launcher whose first outside time is unknown, a file that cannot be
 * read, and a walk over its budget all count as a changed file.
 *
 * Which chats are cleared, and what they owe, is space-side state (`core/turn-power/
 * chat-outside-words.ts`, `clearedReadOwed`), handed in at startup ({@link setClearedReadOwed});
 * unset, nothing here marks, as no chat is cleared. `outside-text-tools.ts` puts the two together
 * (`clearedReadSources`, `clearedInstructionSources`), with the paths each call reads.
 *
 * @module services/runtimes/shared/tools/cleared-file-reads
 */
import { lstatSync, readdirSync, readFileSync, realpathSync, statSync, type Stats } from 'node:fs';
import path from 'node:path';
import type { ClearedReadOwed } from '@dorkos/shared/computer-records';
import { expandTilde } from '../../../../lib/boundary.js';
import { setClearedFileChecks } from './outside-text-tools.js';

/** What a chat's reads owe its launcher, or `undefined` for a chat that was not cleared. */
export type ClearedReadLookup = (sessionId: string) => ClearedReadOwed | undefined;

let lookup: ClearedReadLookup | undefined;

/**
 * Hand over how a chat's cleared state is read (startup), or `undefined` to read none.
 *
 * @param next - The space side's lookup.
 */
export function setClearedReadOwed(next: ClearedReadLookup | undefined): void {
  lookup = next;
}

/** The most entries one call's walk stats; past it, the call counts as reading a changed file. */
const WALK_BUDGET = 5_000;

/**
 * How far before the launcher's first outside time a change still counts: a filesystem can round
 * a file's times down to the second.
 */
const CLOCK_SLACK_MS = 2_000;

/** Whether an entry changed at or after `since`, by its content time or its inode's change time. */
function changedSince(stats: Stats, since: number): boolean {
  return Math.max(stats.mtimeMs, stats.ctimeMs) >= since - CLOCK_SLACK_MS;
}

/** Whether a path is there at all (a link counts, wherever it points). */
function exists(at: string): boolean {
  try {
    lstatSync(at);
    return true;
  } catch (err) {
    // Anything but "not there" cannot show the path absent.
    return (err as NodeJS.ErrnoException).code !== 'ENOENT';
  }
}

/** One walk's budget, and the folders it already entered by their real paths. */
interface Walk {
  left: number;
  entered: Set<string>;
}

/** A fresh walk for one call. */
const newWalk = (): Walk => ({ left: WALK_BUDGET, entered: new Set() });

/**
 * Whether anything at or below a path changed since `since`, within the walk's budget. A link is
 * checked as itself and as what it points at, and a folder it points at is walked too, once; a
 * folder's own times change when an entry is added, removed or renamed in it. A path that is not
 * there is clean only when `missingIsClean` says a missing file loads nothing.
 */
function treeChanged(root: string, since: number, walk: Walk, missingIsClean = false): boolean {
  if (missingIsClean && !exists(root)) return false;
  const stack = [root];
  while (stack.length > 0) {
    const at = stack.pop()!;
    if ((walk.left -= 1) < 0) return true;
    let own: Stats;
    let dir: string = at;
    try {
      own = lstatSync(at);
      if (changedSince(own, since)) return true;
      if (own.isSymbolicLink()) {
        own = statSync(at);
        if (changedSince(own, since)) return true;
        dir = realpathSync(at);
      }
    } catch {
      // A path that cannot be read, or a link to nothing, cannot be shown unchanged.
      return true;
    }
    if (!own.isDirectory()) continue;
    let real: string;
    try {
      real = dir === at ? realpathSync(at) : dir;
    } catch {
      return true;
    }
    if (walk.entered.has(real)) continue;
    walk.entered.add(real);
    try {
      for (const name of readdirSync(at)) stack.push(path.join(at, name));
    } catch {
      return true;
    }
  }
  return false;
}

/**
 * What this chat's reads owe its launcher: `undefined` for a chat that was not cleared, and
 * `'unreadable'` when its cleared state cannot be read, which is not known clean.
 *
 * @param sessionId - The chat making the call, by the id it runs under.
 */
export function clearedReadOwedOf(sessionId: string): ClearedReadOwed | 'unreadable' | undefined {
  try {
    return lookup?.(sessionId);
  } catch {
    return 'unreadable';
  }
}

/**
 * Whether any of these files, or anything at or below these roots, changed since `since`, within
 * one call's walk budget: past it, or on a path that cannot be read, it counts as changed.
 *
 * @param targets - The files a call reads, and the roots it searches or runs in.
 * @param since - Epoch ms.
 */
export function readTargetsChangedSince(
  targets: { files: readonly string[]; roots: readonly string[] },
  since: number
): boolean {
  const walk = newWalk();
  // A root inside another is walked with it, once.
  const roots = [...new Set(targets.roots)].sort((a, b) => a.length - b.length);
  const walked = roots.filter(
    (root, i) => !roots.slice(0, i).some((outer) => root.startsWith(`${outer}${path.sep}`))
  );
  return (
    targets.files.some((file) => treeChanged(file, since, walk)) ||
    walked.some((root) => treeChanged(root, since, walk))
  );
}

/** Every folder from the filesystem root down to `dir`, outermost first. */
function chainTo(dir: string): string[] {
  const chain: string[] = [];
  for (let at = path.resolve(dir); ; at = path.dirname(at)) {
    chain.unshift(at);
    if (path.dirname(at) === at) return chain;
  }
}

/** The instruction files a runtime reads in each folder of the chain, with no tool call. */
const FOLDER_FILES = ['CLAUDE.md', 'CLAUDE.local.md', 'AGENTS.md', 'AGENTS.override.md'];

/** The runtimes' own folders inside a project, each read whole (skills, agents, commands). */
const FOLDER_DIRS = ['.claude', '.codex', '.opencode'];

/** What DorkOS itself hands every turn of the agent from its home. */
const HOME_FILES = ['.dork/SOUL.md', '.dork/NOPE.md', '.dork/HEARTBEAT.md', '.dork/MEMORY.md'];

/**
 * What Claude Code loads from a config folder with no tool call: `~/.claude`, and the folder of
 * the account a chat runs on (`CLAUDE_CONFIG_DIR`), each read whole.
 */
const CLAUDE_ROOT_ENTRIES = ['CLAUDE.md', 'skills', 'agents', 'commands', 'plugins', 'rules'];

/** What a runtime loads for the person from their own home, with no tool call. */
const USER_PATHS = [
  ...CLAUDE_ROOT_ENTRIES.map((name) => `~/.claude/${name}`),
  '~/.codex/AGENTS.md',
  '~/.config/opencode/AGENTS.md',
];

/**
 * Whether any file a runtime or DorkOS loads into a turn on its own changed since `since`
 * (Security M2): the instruction files in every folder from the root down to the working folder
 * and the agent's home, each runtime's own folder in the home, in every folder between it and the
 * working folder and in the working folder, the files DorkOS hands the agent from its home, the
 * person's own, the Claude config folder of the account the chat runs on, and every file their
 * instruction files import with `@path`, up to {@link IMPORT_HOPS} hops. A file that is not
 * there loads nothing; anything else that cannot be read, or a walk past its budget, counts as
 * changed.
 *
 * @param cwd - The turn's working folder.
 * @param home - The agent's home.
 * @param since - Epoch ms.
 * @param claudeRoot - The Claude config folder the chat runs on, when it runs on Claude Code.
 */
export function instructionFilesChangedSince(
  cwd: string,
  home: string,
  since: number,
  claudeRoot?: string
): boolean {
  const walk = newWalk();
  const resolvedHome = path.resolve(home);
  const inHome = (dir: string) =>
    dir === resolvedHome || dir.startsWith(`${resolvedHome}${path.sep}`);
  const folders = [...new Set([...chainTo(cwd), ...chainTo(home)])];
  const targets = [
    ...folders.flatMap((dir) => FOLDER_FILES.map((name) => path.join(dir, name))),
    ...folders
      .filter((dir) => inHome(dir) || dir === path.resolve(cwd))
      .flatMap((dir) => FOLDER_DIRS.map((name) => path.join(dir, name))),
    ...HOME_FILES.map((name) => path.join(resolvedHome, name)),
    ...USER_PATHS.map((named) => expandTilde(named)),
    ...(claudeRoot === undefined
      ? []
      : CLAUDE_ROOT_ENTRIES.map((name) => path.join(path.resolve(claudeRoot), name))),
  ];
  const unique = [...new Set(targets)];
  if (unique.some((target) => treeChanged(target, since, walk, true))) return true;
  // What those files pull in with `@path`, which the runtime loads with no tool call either: the
  // named instruction files, and the memory files of every Claude folder (its `CLAUDE.md`, and
  // every Markdown file under its `rules`). Too many to read counts as changed.
  const claudeFolders = [
    ...unique.filter((target) => path.basename(target) === '.claude'),
    expandTilde(`~/${'.claude'}`),
    ...(claudeRoot === undefined ? [] : [path.resolve(claudeRoot)]),
  ];
  const rules = markdownUnder(claudeFolders.map((dir) => path.join(dir, 'rules')));
  if (rules === 'over') return true;
  const importers = [
    ...unique.filter((target) => IMPORTING_NAMES.has(path.basename(target))),
    ...claudeFolders.map((dir) => path.join(dir, 'CLAUDE.md')),
    ...rules,
  ];
  return importsChanged([...new Set(importers)], since, walk);
}

/** Whether a path is a folder on disk; anything that can't be read is not one. */
function isDirectory(target: string): boolean {
  try {
    return statSync(target).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Every Markdown file under these folders, links followed once each, or `over` past
 * {@link IMPORT_BUDGET} entries or when a folder that is there can't be read. A folder that is
 * not there holds nothing.
 */
function markdownUnder(dirs: readonly string[]): string[] | 'over' {
  const found: string[] = [];
  const seen = new Set<string>();
  const queue = [...dirs];
  let left = IMPORT_BUDGET;
  while (queue.length > 0) {
    const dir = queue.pop()!;
    let entries: string[];
    if (!exists(dir)) continue;
    try {
      const real = realpathSync(dir);
      if (seen.has(real)) continue;
      seen.add(real);
      entries = readdirSync(dir);
    } catch {
      return 'over';
    }
    for (const name of entries) {
      if ((left -= 1) < 0) return 'over';
      const full = path.join(dir, name);
      if (isDirectory(full)) queue.push(full);
      else if (name.toLowerCase().endsWith('.md')) found.push(full);
    }
  }
  return found;
}

/** The instruction files whose `@path` lines a runtime follows (Claude Code's `CLAUDE.md`). */
const IMPORTING_NAMES = new Set(FOLDER_FILES);

/** How many hops of `@path` imports Claude Code follows from an instruction file. */
const IMPORT_HOPS = 5;

/** The most files one check reads for imports; past it, the check counts as changed. */
const IMPORT_BUDGET = 500;

/** The largest file read for imports; a larger one counts as changed. */
const IMPORT_FILE_MAX = 1_000_000;

/** An `@path` import: an `@` at a line's start or after a space, up to the next space. */
const IMPORT_AT = /(?:^|\s)@(\S+)/g;

/** Trailing punctuation a sentence may put after an import, also tried without it. */
const TRAILING = /[.,;:!?)\]}>'"`*_]+$/;

/**
 * The paths a file's `@path` lines name, relative ones against the file's folder as spelled and as
 * its real path (a link's target folder). Spelled widely on purpose: a name that is no file loads
 * nothing, so reading too many only costs a stat.
 */
function importsOf(text: string, file: string, real: string): string[] {
  const found = new Set<string>();
  const dirs = [...new Set([path.dirname(file), path.dirname(real)])];
  for (const [, raw] of text.matchAll(IMPORT_AT)) {
    for (const spelled of new Set([raw!, raw!.replace(TRAILING, '')])) {
      if (!spelled) continue;
      if (spelled.startsWith('~')) found.add(expandTilde(spelled));
      else for (const dir of dirs) found.add(path.resolve(dir, spelled));
    }
  }
  return [...found];
}

/**
 * Whether anything the instruction files import, up to {@link IMPORT_HOPS} hops away, changed
 * since `since` (Security M2). A file is read once, so a cycle ends; a file that is not there
 * imports nothing. A file that cannot be read, one too large to read, or a walk past its budget
 * counts as changed.
 */
function importsChanged(importers: readonly string[], since: number, walk: Walk): boolean {
  const read = new Set<string>();
  let left = IMPORT_BUDGET;
  let level = [...importers];
  for (let hop = 0; hop < IMPORT_HOPS && level.length > 0; hop += 1) {
    const next: string[] = [];
    for (const file of level) {
      if (!exists(file)) continue;
      let text: string;
      let real: string;
      try {
        real = realpathSync(file);
        if (read.has(real)) continue;
        read.add(real);
        if ((left -= 1) < 0) return true;
        const stats = statSync(real);
        // A folder imports nothing; its own entries are checked as a tree below.
        if (!stats.isFile()) continue;
        if (stats.size > IMPORT_FILE_MAX) return true;
        text = readFileSync(real, 'utf8');
      } catch {
        return true;
      }
      for (const target of importsOf(text, file, real)) {
        if (treeChanged(target, since, walk, true)) return true;
        next.push(target);
      }
    }
    level = next;
  }
  return false;
}

// Hand the checks to the read classifier, which reaches them through its port (`outside-text-tools.ts`).
setClearedFileChecks({ clearedReadOwedOf, instructionFilesChangedSince, readTargetsChangedSince });
