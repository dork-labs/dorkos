/**
 * The protected-files list, as a shell command's writes meet it (DOR-4522).
 *
 * Codex's sandbox keeps its shell off the list. Claude Code's deny rules bind its file tools but
 * not its shell, and OpenCode's and Doe's shells had no check at all. So for all three the guard
 * checks every path a command writes against the same list the file tools refuse
 * (`PROTECTED_PATHS`, through `isProtectedPath`): installed packages, the Terminal command, the
 * config and the rest, at every level the list says (Claude Code since DOR-5469, Security M9).
 *
 * Removing or moving a whole folder counts for what is below it: a fixed entry by where it sits,
 * and an entry at any depth (a project's `.dork/plugins`) by the folder it starts with or a
 * bounded walk below (`wholeTakesProtectedWrite`, DOR-5249).
 *
 * It runs in the guard's own process, like the rest of the check, and only when the launch asks
 * for it (`ShellGuardRoots.protectedWrites`).
 *
 * @module services/runtimes/claude-code/shell-guard/protected-writes
 */
import path from 'node:path';
import { protectedPathsAt } from '../../../core/protected-paths/protected-paths.js';
import {
  protectedPathAsWritten,
  protectedPathTest,
  wholeTakesProtectedWrite,
} from '../../../core/protected-paths/protected-path-check.js';
import { diskName } from '../tool-gate/held-turn-reads.js';
import type { ShellGuardRoots } from './shell-check.js';

/** What a command's earlier steps changed: the paths they wrote, and whether one ran `cd`. */
interface EarlierSteps {
  readonly changed: readonly string[];
  readonly folderMoved: boolean;
}

/** What a command's writes may not reach. */
interface ProtectedWrites {
  /**
   * Whether writing `target` changes a protected path, or, for a whole-folder removal or move,
   * takes one with it.
   */
  reaches(target: string, whole: boolean): boolean;
  /**
   * {@link reaches}, for a target an earlier step of the same command may have changed the way to.
   * A path through a file (ENOTDIR) can't exist now, but an earlier step can make it exist: it
   * counts when it names a protected place as written, no link followed; it throws when an earlier
   * step changed a folder on its way or moved the working folder; and otherwise it names nothing.
   * Every other error throws, so the command is refused.
   */
  reachesAfter(target: string, whole: boolean, earlier: EarlierSteps): boolean;
  /**
   * Whether a word written from `cwd` could name a protected path: the cut a padded script's words
   * are kept to, so the cut never drops one that does.
   */
  mayName(word: string, cwd: string): boolean;
}

/** Every literal name the list's writes hold, three letters or more, lowercased. */
function listedNames(full: boolean): string[] {
  return [
    ...new Set(
      protectedPathsAt(full)
        .filter((entry) => entry.deny === 'write')
        .flatMap((entry) =>
          entry.path
            .split('/')
            .map((part) => part.split('*')[0]!.toLowerCase())
            .filter((part) => part.length >= 3)
        )
    ),
  ];
}

/**
 * Whether a command's text names something on the protected-files list's writes, in any case:
 * a quick cut for when no check runs, with no folder worked out and nothing read from disk.
 *
 * @param text - The command line.
 */
export function namesProtectedWrite(text: string): boolean {
  const lower = text.toLowerCase();
  return [...listedNames(false), ...listedNames(true)].some((name) => lower.includes(name));
}

/** Whether `child` is `parent` or below it, in any letter case ({@link diskName} too). */
function within(parent: string, child: string): boolean {
  const relative = path.relative(diskName(parent).toLowerCase(), diskName(child).toLowerCase());
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

/**
 * The list's writes for one launch, or `null` when the launch did not ask for them.
 *
 * @param roots - This launch's folders.
 * @param spellings - A folder's spellings: as given and where it really is.
 */
export function protectedWrites(
  roots: ShellGuardRoots,
  spellings: (folder: string) => string[]
): ProtectedWrites | null {
  if (!roots.protectedWrites) return null;
  const full = roots.full === true;
  const agentHomes = roots.agentHomes();
  const listRoots = {
    cwd: roots.cwd,
    data: roots.dorkHome,
    home: roots.home,
    accounts: roots.accounts,
    agentFolders: [roots.cwd],
    agentHomes,
    ...(roots.openHome ? { openHome: roots.openHome } : {}),
    full,
  };
  // A home opened to its own agent: its setup is the agent's to write, its agent file is not.
  const opened = new Set(roots.openHome ? spellings(roots.openHome).map(diskName) : []);
  const test = protectedPathTest(listRoots, 'write');
  const asWritten = protectedPathAsWritten(listRoots, 'write');
  const entries = protectedPathsAt(full).filter((entry) => entry.deny === 'write');
  // Where each entry starts, before any wildcard: removing a folder above one removes it too.
  const fixed = entries.flatMap((entry) => {
    const bases =
      entry.root === 'data'
        ? [roots.dorkHome]
        : entry.root === 'home'
          ? [roots.home]
          : entry.root === 'account'
            ? roots.accounts
            : entry.root === 'agent-home'
              ? agentHomes
              : [];
    const literal = entry.path.split('/').filter((_, i, all) => {
      return !all.slice(0, i + 1).some((one) => one.includes('*'));
    });
    const ownable = entry.root === 'agent-home' && entry.path !== '.dork/agent.json';
    return bases
      .flatMap(spellings)
      .filter((base) => !(ownable && opened.has(diskName(base))))
      .map((base) => path.join(base, ...literal));
  });
  // Every literal name in the list, for a word that names one by a spelling not worked out yet.
  const names = listedNames(full);
  // A target is checked as named and where it really is, most often one path: walk it once.
  const walked = new Map<string, boolean>();
  const takes = (target: string): boolean => {
    let found = walked.get(target);
    if (found === undefined) walked.set(target, (found = wholeTakesProtectedWrite(target, full)));
    return found;
  };
  const reaches = (target: string, whole: boolean): boolean =>
    test(target) || (whole && (fixed.some((one) => within(target, one)) || takes(target)));
  return {
    reaches,
    reachesAfter: (target, whole, earlier) => {
      try {
        return reaches(target, whole);
      } catch (err) {
        if ((err as { code?: unknown } | null)?.code !== 'ENOTDIR') throw err;
        if (asWritten(target) || (whole && fixed.some((one) => within(target, one)))) return true;
        if (earlier.folderMoved || earlier.changed.some((one) => within(one, target))) throw err;
        return false;
      }
    },
    mayName: (word, cwd) => {
      const lower = word.toLowerCase();
      if (names.some((name) => lower.includes(name))) return true;
      // A relative word inside a protected folder names a protected path whatever it says.
      try {
        return reaches(cwd, false) || reaches(path.resolve(cwd, word), false);
      } catch {
        return true;
      }
    },
  };
}
