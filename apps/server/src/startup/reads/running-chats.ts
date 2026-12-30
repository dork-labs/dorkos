/**
 * The chats an agent has a turn running in, for what its work hands on when a call names no chat
 * (`turn-power/chat-row/chat-key-limit.ts`).
 *
 * @module startup/reads/running-chats
 */
import { sessionAgentNow } from '../../services/core/agent-identity/session-agent.js';
import { getRunRecord } from '../../services/runs/index.js';

/**
 * Every chat of the agent with a live run, from the run record: marked turns and unmarked alike.
 *
 * @param agentPath - The agent's home.
 */
export function runningChatsOf(agentPath: string): string[] {
  return (getRunRecord()?.store.liveRuns() ?? [])
    .map((run) => run.sessionId)
    .filter((chat) => sessionAgentNow(chat) === agentPath);
}
