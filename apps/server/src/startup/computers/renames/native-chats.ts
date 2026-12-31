/**
 * Whether a runtime on this Mac already has a chat DorkOS holds no record of, such as one begun in
 * the runtime's own app (step W20 S4a). Runtimes answer later, and a report from another computer is
 * decided at once, so the first ask starts the lookup and the same report, sent again, finds it.
 * A runtime with no lookup keeps its chats in DorkOS's own records, which are read apart.
 *
 * @module startup/computers/renames/native-chats
 */
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';

/** How long an answer counts: a chat can be begun in the meantime. */
const KEEP_MS = 60_000;

/** The most ids remembered, the oldest dropped first: one dropped is only looked up again. */
const MEMORY = 1_000;

/** What is known now: a runtime has it, none does, or the answer is still to come. */
export type NativeChat = 'here' | 'none' | 'asking';

/**
 * Open the lookup.
 *
 * @param runtimes - This Mac's own runtimes.
 * @param now - The clock (ms).
 * @returns Answers for one id. A lookup that fails is asked anew, so its id is never `none`.
 */
export function nativeChats(
  runtimes: () => readonly Pick<AgentRuntime, 'findSession'>[],
  now: () => number = Date.now
): (chatId: string) => NativeChat {
  const asked = new Map<string, { answer: NativeChat; at: number }>();
  const find = async (chatId: string): Promise<NativeChat> => {
    const found = await Promise.all(runtimes().map((runtime) => runtime.findSession?.(chatId)));
    return found.some(Boolean) ? 'here' : 'none';
  };
  return (chatId) => {
    const known = asked.get(chatId);
    if (known && (known.answer === 'asking' || now() - known.at < KEEP_MS)) return known.answer;
    asked.delete(chatId);
    asked.set(chatId, { answer: 'asking', at: now() });
    if (asked.size > MEMORY) asked.delete(asked.keys().next().value!);
    find(chatId).then(
      (answer) => asked.set(chatId, { answer, at: now() }),
      () => asked.delete(chatId)
    );
    return 'asking';
  };
}
