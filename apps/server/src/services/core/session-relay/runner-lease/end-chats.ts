/**
 * What the end of an agent's runner lease does to the agent's runs on this
 * computer (spec `space-computer-contract` §9, step W18; Security's C14): every
 * chat working under the agent's own folder is ended, on each runtime here,
 * at once. A runtime that cannot end one leaves it out; nothing here throws.
 *
 * @module services/core/session-relay/runner-lease/end-chats
 */
import path from 'node:path';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';

/**
 * End every chat whose folder is `folder` or under it, on each runtime.
 *
 * @param runtimes - The runtimes registered here.
 * @param folder - The agent's own folder on this computer.
 * @returns The ids of the chats ended.
 */
export async function endChatsUnder(
  runtimes: readonly Pick<AgentRuntime, 'endSessionsWhere'>[],
  folder: string
): Promise<string[]> {
  const root = path.resolve(folder);
  const inside = (cwd: string | undefined) => {
    if (cwd === undefined) return false;
    const at = path.resolve(cwd);
    return at === root || at.startsWith(root + path.sep);
  };
  const ended = await Promise.all(
    runtimes.map((runtime) =>
      runtime.endSessionsWhere((session) => inside(session.cwd)).catch((): string[] => [])
    )
  );
  return ended.flat();
}
