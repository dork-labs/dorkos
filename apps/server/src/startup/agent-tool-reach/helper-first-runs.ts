/**
 * The run each helper of a chat was first seen calling under (C11-3, the
 * strict later-helper rule for helpers no run registered).
 *
 * A helper Claude Code names but whose run never registered it (a fork, a
 * workflow agent, a `task_started` that raced the call) is allowed mid-turn as
 * the live run's own call. Without this, such a helper started by one turn
 * would be taken as the NEXT turn's own once that turn begins. So the first run
 * a helper id is seen calling under is kept, per chat, in this process's
 * memory, and a later run never inherits it. A restart forgets it, as it
 * forgets every ended-run marker, and a helper's process does not outlive the
 * server's.
 *
 * @module startup/agent-tool-reach/helper-first-runs
 */
import { chatKeyOf } from '../../services/session/turn-port/index.js';

/** How many chats are kept; the oldest is dropped past it. */
const MAX_CHATS = 1_000;

/** The memory: chat key → helper id → the run it was first seen under. */
export type HelperFirstRuns = (chatId: string, helperId: string, runId: string) => string;

/**
 * Make the memory: given a chat, a helper and the run a call names now, it
 * records that run when the helper was never seen in the chat, and answers the
 * run the helper was first seen under.
 */
export function createHelperFirstRuns(): HelperFirstRuns {
  const chats = new Map<string, Map<string, string>>();
  return (chatId, helperId, runId) => {
    const key = chatKeyOf(chatId);
    let helpers = chats.get(key);
    if (!helpers) {
      if (chats.size >= MAX_CHATS) chats.delete(chats.keys().next().value!);
      helpers = new Map();
      chats.set(key, helpers);
    }
    const first = helpers.get(helperId);
    if (first !== undefined) return first;
    helpers.set(helperId, runId);
    return runId;
  };
}
