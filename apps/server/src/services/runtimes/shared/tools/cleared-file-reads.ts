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
import { lstatSync, readdirSync, realpathSync, statSync, type Stats } from 'node:fs';
import path from 'node:path';
import type { ClearedReadOwed } from '@dorkos/shared/computer-records';
import { expandTilde } from '../../../../lib/boundary.js';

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
 * person's own, and the Claude config folder of the account the chat runs on. A file that is not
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
  return [...new Set(targets)].some((target) => treeChanged(target, since, walk, true));
}
