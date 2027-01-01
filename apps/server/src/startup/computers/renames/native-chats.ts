/**
 * Whether a runtime on this Mac already has a chat DorkOS holds no record of, such as one begun in
 * the runtime's own app (step W20 S4a). Runtimes answer later, and a report from another computer is
 * decided at once, so the first ask starts the lookup and the same report, sent again soon, finds it.
 * A runtime with no lookup keeps its chats in DorkOS's own records, which are read apart.
 *
 * **Asking always ends**: a lookup that fails, or takes longer than {@link LOOKUP_MAX_MS}, is
 * `unreadable`, which counts as a chat a runtime here may have.
 *
 * @module startup/computers/renames/native-chats
 */
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';

/** How long an answer counts: a chat can be begun in the meantime. */
const KEEP_MS = 60_000;

/** The longest one lookup is waited for. */
const LOOKUP_MAX_MS = 30_000;

/** The most ids remembered, the oldest dropped first: one dropped is only looked up again. */
const MEMORY = 1_000;

/**
 * The most lookups going at once; one past it is started on a later ask.
 *
 * @internal Exported for testing.
 */
export const LOOKUPS_AT_ONCE = 8;

/** What is known now: a runtime has it, none does, nobody can say, or the answer is still to come. */
export type NativeChat = 'here' | 'none' | 'unreadable' | 'asking';

/**
 * Open the lookup.
 *
 * @param runtimes - This Mac's own runtimes.
 * @param now - The clock (ms).
 * @returns Answers for one id.
 */
export function nativeChats(
  runtimes: () => readonly Pick<AgentRuntime, 'findSession'>[],
  now: () => number = Date.now
): (chatId: string) => NativeChat {
  const asked = new Map<string, { answer: NativeChat; at: number }>();
  let going = 0;
  const find = async (chatId: string): Promise<NativeChat> => {
    const found = await Promise.all(runtimes().map((runtime) => runtime.findSession?.(chatId)));
    return found.some(Boolean) ? 'here' : 'none';
  };
  return (chatId) => {
    const known = asked.get(chatId);
    if (known && (known.answer === 'asking' || now() - known.at < KEEP_MS)) return known.answer;
    if (going >= LOOKUPS_AT_ONCE) return 'asking';
    const entry = { answer: 'asking' as NativeChat, at: now() };
    asked.delete(chatId);
    asked.set(chatId, entry);
    if (asked.size > MEMORY) asked.delete(asked.keys().next().value!);
    going += 1;
    let over = false;
    // Kept on the entry: an id dropped meanwhile is not remembered again by its late answer.
    const end = (answer: NativeChat) => {
      if (over) return;
      over = true;
      going -= 1;
      clearTimeout(tooLong);
      Object.assign(entry, { answer, at: now() });
    };
    const tooLong = setTimeout(() => end('unreadable'), LOOKUP_MAX_MS);
    tooLong.unref?.();
    find(chatId).then(end, () => end('unreadable'));
    return 'asking';
  };
}
