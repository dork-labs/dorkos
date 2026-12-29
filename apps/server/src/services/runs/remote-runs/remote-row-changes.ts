/**
 * What a person may change about a remote chat's waiting row (spec
 * `space-computer-contract` §6.4, §9; step W18): its words and its place, or
 * take it off the queue.
 *
 * - **The row is what is sent.** It is the one copy of the words, so a change
 *   here is the change to what the agent gets (`remote-queue-rows.ts`).
 * - **Only until it is sent.** From the write that sends it (`starting`), a row
 *   takes no change and can't be removed: `launching`. Its words may have
 *   reached the computer, so nobody is shown words that did not go. A run the
 *   computer sent back waits again, and so does its row.
 * - **The same rules as this Mac's queue** (`queued-message-edits.ts`): another
 *   chat's message and an installed command are never reworded, and words that
 *   came from the network hold their turn to the runtime's default.
 * - **Removing a row cancels its run in the same write.** Nothing else would: a
 *   run whose chat its agent has left is parked, so no later pass would find its
 *   row gone. A person's Stop empties the line whatever was sent, and hands back
 *   only the words the person wrote.
 *
 * @module services/runs/remote-runs/remote-row-changes
 */
import { isChatClientId } from '@dorkos/shared/chat-client-id';
import type { QueuedMessage } from '@dorkos/shared/schemas';
import type { StartTurns } from '../effects/start-turns.js';
import type { RunStore } from '../run-store.js';
import type { RemoteChatQueue } from './remote-chat-queue.js';

/** The run record, as a change needs it. */
export interface RowRecord {
  readonly store: Pick<RunStore, 'transaction' | 'findByQueueMessage'>;
  readonly starts: Pick<StartTurns, 'cancel' | 'savedStart' | 'holdToDefault'>;
}

/** Why a row's change was refused: it is being sent, or its words are not a person's to change. */
export type RowRefusal = 'launching' | 'not-yours' | 'package-command';

/** Whether the row was sent, or is being sent now: its words can't change any more. */
function isSent(
  record: RowRecord,
  queue: Pick<RemoteChatQueue, 'get'>,
  sessionId: string,
  messageId: string
): boolean {
  const row = queue.get(messageId);
  if (row?.sessionId !== sessionId) return false;
  return (
    row.state === 'in_turn' || record.store.findByQueueMessage(messageId)?.status === 'starting'
  );
}

/** Whether a row holds words the person did not write: another chat's, or a to-do's. */
function holdsOthersWords(
  record: RowRecord | undefined,
  queue: Pick<RemoteChatQueue, 'get'>,
  messageId: string
): boolean {
  const window = queue.get(messageId)?.clientMessageId ?? '';
  return (
    record?.store.findByQueueMessage(messageId)?.origin?.kind === 'chat-message' ||
    isChatClientId(window) ||
    window === 'todos'
  );
}

/** Why a row's words are not a person's to reword, if they aren't. */
function heldWords(
  record: RowRecord,
  queue: Pick<RemoteChatQueue, 'get'>,
  messageId: string
): RowRefusal | undefined {
  if (holdsOthersWords(record, queue, messageId)) return 'not-yours';
  const run = record.store.findByQueueMessage(messageId);
  const start = run && record.starts.savedStart(run.id);
  return start?.chatBox?.packageCommand ? 'package-command' : undefined;
}

/**
 * Reword a waiting row, move it, or both, in one write.
 *
 * @param record - The run record, once it is open.
 * @param queue - The remote queue.
 * @param sessionId - The chat.
 * @param messageId - The row.
 * @param edit - New words, a move, and whether the words came from the network.
 * @returns The row as it now reads, why it was refused, or `undefined` for no such row.
 */
export function editRemoteRow(
  record: RowRecord | undefined,
  queue: Pick<RemoteChatQueue, 'edit' | 'get'>,
  sessionId: string,
  messageId: string,
  edit: Parameters<RemoteChatQueue['edit']>[2] & { holdToDefault?: boolean }
): QueuedMessage | RowRefusal | undefined {
  // With no run record yet nobody knows whether it was sent, so nothing changes.
  if (!record) return 'launching';
  return record.store.transaction(() => {
    if (isSent(record, queue, sessionId, messageId)) return 'launching';
    const refused = edit.content === undefined ? undefined : heldWords(record, queue, messageId);
    if (refused && queue.get(messageId)?.sessionId === sessionId) return refused;
    const row = queue.edit(sessionId, messageId, edit);
    const run = row && edit.holdToDefault && record.store.findByQueueMessage(messageId);
    if (run) record.starts.holdToDefault(run.id);
    return row;
  });
}

/** Remove rows and cancel their waiting runs, in one write. */
function removing(
  record: RowRecord | undefined,
  remove: () => readonly QueuedMessage[]
): QueuedMessage[] {
  if (!record) return [...remove()];
  return record.store.transaction(() => {
    const removed = remove();
    for (const row of removed) {
      const run = record.store.findByQueueMessage(row.id);
      if (run?.status === 'queued') record.starts.cancel(run.id, 'removed');
    }
    return [...removed];
  });
}

/**
 * Remove one waiting row or restored draft, and cancel its run if it still waits.
 *
 * @param record - The run record, once it is open.
 * @param queue - The remote queue.
 * @param sessionId - The chat.
 * @param messageId - The row.
 * @returns The row, `launching` when it is already being sent, or `undefined` for no such row.
 */
export function removeRemoteRow(
  record: RowRecord | undefined,
  queue: Pick<RemoteChatQueue, 'remove' | 'get'>,
  sessionId: string,
  messageId: string
): QueuedMessage | 'launching' | undefined {
  if (!record || isSent(record, queue, sessionId, messageId)) return 'launching';
  return removing(record, () => {
    const row = queue.remove(sessionId, messageId);
    return row ? [row] : [];
  })[0];
}

/**
 * Empty a chat's remote queue (a person's Stop), and cancel each run that still
 * waits. Another agent's message goes with the rest, but its words are never
 * handed back: they would become the person's own draft (as on this Mac, DOR-3060).
 *
 * @param record - The run record, once it is open.
 * @param queue - The remote queue.
 * @param sessionId - The chat.
 * @returns How many rows went, and the ones that hold the person's own words.
 */
export function clearRemoteRows(
  record: RowRecord | undefined,
  queue: Pick<RemoteChatQueue, 'clear' | 'get' | 'list'>,
  sessionId: string
): { removed: number; own: QueuedMessage[] } {
  // Whose words a row holds is read before the row is gone.
  const others = new Set(
    queue
      .list(sessionId)
      .filter((row) => holdsOthersWords(record, queue, row.id))
      .map((row) => row.id)
  );
  const removed = removing(record, () => queue.clear(sessionId));
  return { removed: removed.length, own: removed.filter((row) => !others.has(row.id)) };
}
