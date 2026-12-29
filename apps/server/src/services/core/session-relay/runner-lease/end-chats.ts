/**
 * What the end of an agent's runner lease does to the agent's runs on this
 * computer (spec `space-computer-contract` §9, step W18; Security's C14): every
 * chat working under the agent's own folder is ended, on each runtime here,
 * at once. Nothing here throws, and the answer says whether anything is left,
 * so a remove says `released` only once nothing of the agent can still act.
 *
 * @module services/core/session-relay/runner-lease/end-chats
 */
import { realpathSync } from 'node:fs';
import path from 'node:path';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { LeaseEnd } from './runner-leases.js';

/** The longest a remove waits for the chats to end: under the home's 30 s for an answer. */
const END_CHATS_WAIT_MS = 20_000;

/**
 * A folder's real path, also once it is deleted: the deepest part that still
 * exists is resolved and the rest is added back. `null` when a part that
 * exists cannot be resolved.
 */
function realOrNull(folder: string): string | null {
  const absolute = path.resolve(folder);
  for (let at = absolute; ; at = path.dirname(at)) {
    try {
      return path.join(realpathSync(at), path.relative(at, absolute));
    } catch (error) {
      const gone = ['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '');
      if (!gone || at === path.dirname(at)) return null;
    }
  }
}

/** Whether `at` is `root` or under it; both absolute. */
function isUnder(at: string, root: string): boolean {
  return at === root || at.startsWith(root + path.sep);
}

/**
 * Where a chat works, against the agent's folder. Compared as written and by
 * real path, since a runtime may keep either: Doe keeps the real one, and the
 * data folder may be reached through a link.
 *
 * @param folder - The agent's own folder on this computer.
 * @returns Reads one chat's folder: `unknown` when it is not known, or a real
 *   path cannot be read.
 */
function placeAgainst(
  folder: string
): (cwd: string | undefined) => 'inside' | 'outside' | 'unknown' {
  const root = path.resolve(folder);
  const realRoot = realOrNull(folder);
  return (cwd) => {
    if (cwd === undefined) return 'unknown';
    if (isUnder(path.resolve(cwd), root)) return 'inside';
    const real = realOrNull(cwd);
    if (real === null || realRoot === null) return 'unknown';
    return isUnder(real, realRoot) ? 'inside' : 'outside';
  };
}

/**
 * End every chat whose folder is `folder` or under it, on each runtime, then
 * look again.
 *
 * @param runtimes - The runtimes registered here.
 * @param folder - The agent's own folder on this computer.
 * @param stopped - Told how many chats each runtime ended, as it ends them.
 * @returns Whether none is left. A runtime that failed, or a live chat whose
 *   folder is unknown, counts as one that may be.
 */
export async function endChatsUnder(
  runtimes: readonly Pick<AgentRuntime, 'endSessionsWhere'>[],
  folder: string,
  stopped?: (chats: number) => void
): Promise<boolean> {
  const placeOf = placeAgainst(folder);
  const clear = await Promise.all(
    runtimes.map(async (runtime) => {
      try {
        const ended = await runtime.endSessionsWhere(
          (session) => placeOf(session.cwd) === 'inside'
        );
        stopped?.(ended.length);
        let left = false;
        // Picks nothing, so it ends nothing: it only shows what is still live.
        await runtime.endSessionsWhere((session) => {
          left ||= placeOf(session.cwd) !== 'outside';
          return false;
        });
        return !left;
      } catch {
        return false;
      }
    })
  );
  return clear.every(Boolean);
}

/**
 * One ending at a time for each agent: asked again while one is under way, it
 * answers with that one.
 *
 * @param end - Ends the agent's chats here, told why; whether none is left.
 * @param waitMs - How long an answer may take; past it, the answer is `false`.
 * @returns Ends one agent's chats. Never rejects.
 */
export function chatEnder(
  end: (agentId: string, why: LeaseEnd) => Promise<boolean>,
  waitMs = END_CHATS_WAIT_MS
): (agentId: string, why: LeaseEnd) => Promise<boolean> {
  const underWay = new Map<string, Promise<boolean>>();
  return (agentId, why) => {
    const running = underWay.get(agentId);
    if (running) return running;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), waitMs);
      (timer as { unref?: () => void }).unref?.();
    });
    const answer = Promise.race([end(agentId, why).catch(() => false), late]).finally(() => {
      clearTimeout(timer);
      underWay.delete(agentId);
    });
    underWay.set(agentId, answer);
    return answer;
  };
}
