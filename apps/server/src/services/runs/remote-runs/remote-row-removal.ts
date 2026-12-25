/**
 * Taking a remote chat's waiting row off its queue (spec
 * `space-computer-contract` §6.4, §9; step W18): the run that would have said
 * those words is cancelled in the same write. Nothing else would: a run whose
 * chat its agent has left is parked, so no later pass would find its row gone.
 *
 * A run already sent keeps going: its words may have reached the computer.
 *
 * @module services/runs/remote-runs/remote-row-removal
 */
import type { QueuedMessage } from '@dorkos/shared/schemas';
import type { StartTurns } from '../effects/start-turns.js';
import type { RunStore } from '../run-store.js';
import type { RemoteChatQueue } from './remote-chat-queue.js';

/** The run record, as a removal needs it. */
export interface RowRecord {
  readonly store: Pick<RunStore, 'transaction' | 'findByQueueMessage'>;
  readonly starts: Pick<StartTurns, 'cancel'>;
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
 */
export function removeRemoteRow(
  record: RowRecord | undefined,
  queue: Pick<RemoteChatQueue, 'remove'>,
  sessionId: string,
  messageId: string
): QueuedMessage | undefined {
  return removing(record, () => {
    const row = queue.remove(sessionId, messageId);
    return row ? [row] : [];
  })[0];
}

/**
 * Empty a chat's remote queue (a person's Stop), and cancel each run that still waits.
 *
 * @param record - The run record, once it is open.
 * @param queue - The remote queue.
 * @param sessionId - The chat.
 */
export function clearRemoteRows(
  record: RowRecord | undefined,
  queue: Pick<RemoteChatQueue, 'clear'>,
  sessionId: string
): QueuedMessage[] {
  return removing(record, () => queue.clear(sessionId));
}
