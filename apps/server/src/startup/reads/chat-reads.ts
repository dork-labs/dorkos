/**
 * The chat reads the space side is handed (spec `space-computer-contract`
 * §6.2, step W8): a chat list and its removals, read through the runtimes' own
 * list reads, never by importing turn code into a space-side domain. Both
 * composition roots (the server's and the harness's) wire them.
 *
 * @module startup/reads/chat-reads
 */
import type { Session } from '@dorkos/shared/types';
import { wireChatRemoval } from '../../services/canvas/index.js';
import { runtimeRegistry } from '../../services/core/runtime-registry.js';
import { listRecentSessions } from '../../services/session/catalog/recent-sessions.js';
import { onSessionRemoved } from '../../services/session/catalog/session-list-broadcaster.js';
import { setRecentChatsSource } from '../../services/tasks/agent-mode/file-cap/ordinary-turns.js';

/**
 * The newest chats in some agents' folders, across this computer's runtimes,
 * newest first. A runtime registered after boot counts too.
 *
 * @param agentPaths - The agents' folders.
 * @param limit - Most chats returned.
 */
export async function recentChats(agentPaths: string[], limit: number): Promise<Session[]> {
  const { sessions } = await listRecentSessions({
    runtimes: runtimeRegistry.listRuntimes(),
    agentPaths,
    limit,
  });
  return sessions;
}

/** Hand the space side its chat reads: the task row note's list, and the canvas's removals. */
export function wireChatReads(): void {
  setRecentChatsSource(recentChats);
  wireChatRemoval(onSessionRemoved);
}
