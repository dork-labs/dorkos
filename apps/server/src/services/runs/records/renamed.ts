/**
 * Which ids a run's chat has gone by, as the space's own run record saw them,
 * and whether a `chat_renamed` record may carry a chat's marks to a new id
 * (spec `computer-side-starts-alone` §5.5, C23b part 3, Security B3).
 *
 * A rename moves a chat's runs to the new id before the computer reports it,
 * so the run row alone no longer names the old id. {@link moveRunsOfChat}
 * keeps it here, in memory and bounded: a run past the bound, or from before a
 * restart, knows only its row's id, so a rename of it is refused, never
 * guessed.
 *
 * @module services/runs/records/renamed
 */
import type { RunStore } from '../run-store.js';
import type { TurnRun } from '../run-types.js';

/** The most runs whose chat's other ids are kept; the oldest goes first. */
const MAX_RUNS = 10_000;

/** Run id → the ids its chat has gone by, besides the one on its row. */
const chatIds = new Map<string, Set<string>>();
/** Runs a rename moved onto an id that already held another chat's runs. */
const onAnotherChat = new Set<string>();

/** Keep one more id for a run's chat. */
function noteChatId(runId: string, chatId: string): void {
  const ids = chatIds.get(runId) ?? new Set<string>();
  ids.add(chatId);
  chatIds.delete(runId);
  chatIds.set(runId, ids);
  while (chatIds.size > MAX_RUNS) {
    const oldest = chatIds.keys().next().value!;
    chatIds.delete(oldest);
    onAnotherChat.delete(oldest);
  }
}

/** Whether an id is one the run's own chat goes by or went by. */
function isRunsChat(store: RunStore, run: TurnRun, chatId: string): boolean {
  return (
    run.sessionId === chatId ||
    store.getForChat(run.id, chatId) !== undefined ||
    chatIds.get(run.id)?.has(chatId) === true
  );
}

/**
 * Move a chat's runs to its new id (`RunStore.rekeyChat`), keeping the id they
 * left, and whether the new id already held runs of a chat that never went by
 * the old one.
 *
 * @param store - The run record.
 * @param from - The id the runs are kept under.
 * @param to - The id they move to.
 * @throws When both chats hold a live run, as the store does: nothing is kept then.
 */
export function moveRunsOfChat(store: RunStore, from: string, to: string): void {
  const moving = store.listForChat(from).filter((run) => run.sessionId === from);
  const theirs = store.listForChat(to).some((run) => !isRunsChat(store, run, from));
  store.rekeyChat(from, to);
  for (const run of moving) {
    noteChatId(run.id, from);
    if (theirs) onAnotherChat.add(run.id);
  }
}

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
  if (onAnotherChat.has(run.id) && run.sessionId === to) return 'a rename onto another chat’s id';
  if (isRunsChat(store, run, to)) return undefined;
  if (store.listForChat(to).length > 0 || known(to)) return 'a rename onto another chat’s id';
  noteChatId(run.id, to);
  return undefined;
}
