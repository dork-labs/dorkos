/**
 * A file read by a chat a person cleared of its launcher's carried mark (spec `fewer-asks` item
 * 12, Security's file-laundering Must): a file that changed since the launcher first took outside
 * words may hold the launcher's words, so the read carries the launcher's sources. The launcher
 * could otherwise write what it read into a file and have the clean chat read it back.
 *
 * Every local read counts, wherever it is (the chat's own folder, its working folder, any
 * project): a file read checks its file; a search, or a shell command, checks its root and every
 * path the command spells, by a walk with a budget. Fails closed: an input that cannot be read, a
 * path built when the command runs, a launcher whose first outside time is unknown, a file that
 * cannot be read, and a walk over its budget all count as a changed file. Reads that already
 * mark (`outside-text-tools.ts`) are checked as well, so their row names the launcher's sources.
 *
 * Which chats are cleared, and what they owe, is space-side state (`core/turn-power/
 * chat-outside-words.ts`, `clearedReadOwed`), handed in at startup ({@link setClearedReadOwed}); unset, nothing here
 * marks, as no chat is cleared. `outside-text-tools.ts` puts the two together
 * (`clearedReadSources`), with the paths each call reads.
 *
 * @module services/runtimes/shared/tools/cleared-file-reads
 */
import { lstatSync, readdirSync, statSync, type Stats } from 'node:fs';
import path from 'node:path';
import type { ReadMarkSource } from '@dorkos/shared/computer-records';

/** What a cleared chat's reads owe its launcher, as the space side answers. */
export interface ClearedReadOwed {
  /** When the launcher first took outside words (epoch ms); `undefined` when unknown. */
  since: number | undefined;
  /** The launcher's sources. */
  sources: readonly ReadMarkSource[];
}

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

/**
 * Whether anything at or below a path changed since `since`, within the budget left. A link is
 * checked as itself, and a file read through one as its target too; a folder's own times change
 * when an entry is added, removed or renamed in it.
 */
function treeChanged(root: string, since: number, budget: { left: number }): boolean {
  const stack = [root];
  while (stack.length > 0) {
    const at = stack.pop()!;
    if ((budget.left -= 1) < 0) return true;
    let own: Stats;
    try {
      own = lstatSync(at);
      if (changedSince(own, since)) return true;
      if (at === root && own.isSymbolicLink()) {
        own = statSync(at);
        if (changedSince(own, since)) return true;
      }
    } catch {
      // A path that cannot be read cannot be shown unchanged.
      return true;
    }
    if (!own.isDirectory()) continue;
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
  const budget = { left: WALK_BUDGET };
  // A root inside another is walked with it, once.
  const roots = [...new Set(targets.roots)].sort((a, b) => a.length - b.length);
  const walked = roots.filter(
    (root, i) => !roots.slice(0, i).some((outer) => root.startsWith(`${outer}${path.sep}`))
  );
  return (
    targets.files.some((file) => treeChanged(file, since, budget)) ||
    walked.some((root) => treeChanged(root, since, budget))
  );
}
