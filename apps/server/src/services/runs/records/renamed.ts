/**
 * Which ids a run's chat has gone by, as the space's own run record saw them,
 * and whether a `chat_renamed` record may carry a chat's marks to a new id
 * (spec `computer-side-starts-alone` §5.5, C23b part 3, Security B3).
 *
 * A rename moves a chat's runs to the new id before the computer reports it,
 * so the run row alone no longer names the old id. `run-facts-sink.ts`
 * keeps it as it moves them, in memory and bounded: a run past the bound, or from before a
 * restart, knows only its row's id, so a rename of it is refused, never
 * guessed.
 *
 * @module services/runs/records/renamed
 */
import { isRunsChat, movedOntoAnotherChat, noteChatId } from '../run-facts-sink.js';
import type { RunStore } from '../run-store.js';
import type { TurnRun } from '../run-types.js';

/**
 * Why a rename may not carry its chat's marks, or `undefined` when it may: the
 * old id must be a chat of the named run, and the new one unknown to the space
 * or already that same chat's. An accepted new id becomes the run's chat's, so
 * the same rename reported again is accepted again.
 *
 * @param store - The run record.
 * @param run - The run the record names, already checked as this computer's.
 * @param rename - The old id and the new one.
 * @param rename.fromChatId - The id the chat went by.
 * @param rename.toChatId - The id it goes by now.
 * @param known - Whether the space holds any other record of a chat.
 */
export function renameRefusal(
  store: RunStore,
  run: TurnRun,
  { fromChatId: from, toChatId: to }: { fromChatId: string; toChatId: string },
  known: (chatId: string) => boolean
): string | undefined {
  if (!isRunsChat(store, run, from)) return 'a rename of a chat that is not the run’s';
  if (movedOntoAnotherChat(run) && run.sessionId === to) return 'a rename onto another chat’s id';
  if (isRunsChat(store, run, to)) return undefined;
  if (store.listForChat(to).length > 0 || known(to)) return 'a rename onto another chat’s id';
  noteChatId(run.id, to);
  return undefined;
}
