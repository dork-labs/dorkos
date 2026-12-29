/**
 * The queue API's second store (spec `space-computer-contract` §6.4; step
 * W15): a chat bound to another computer keeps its waiting words in the
 * home's `remote_chat_queue`, served through the same list, edit, remove,
 * clear and `queue_update` as this Mac's queue. Startup seats the remote
 * queue here; with none seated, every chat's queue is this Mac's, as before.
 *
 * @module services/session/remote-queue/remote-queue-seat
 */
import type { QueuedMessage } from '@dorkos/shared/schemas';
import type { MoveTarget } from '../message-queue-store.js';

/** The remote queue, as the queue API asks it. */
export interface RemoteQueueSeat {
  /** Whether the chat's queue is the remote one (its binding, else its agent's placement). */
  owns(sessionId: string): boolean;
  list(sessionId: string): QueuedMessage[];
  edit(
    sessionId: string,
    messageId: string,
    edit: { content?: string; move?: MoveTarget; holdToDefault?: boolean }
  ): QueuedMessage | 'launching' | 'not-yours' | 'package-command' | undefined;
  remove(sessionId: string, messageId: string): QueuedMessage | 'launching' | undefined;
  /** Empty it: how many rows went, and the ones that hold the person's own words. */
  clear(sessionId: string): { removed: number; own: QueuedMessage[] };
}

let seated: RemoteQueueSeat | undefined;

/**
 * Seat (or clear) the remote queue. Startup calls it once.
 *
 * @param seat - The remote queue, or `undefined`.
 */
export function setRemoteQueueSeat(seat: RemoteQueueSeat | undefined): void {
  seated = seat;
}

/**
 * The remote queue when it holds this chat's words, else `undefined`.
 *
 * @param sessionId - The chat.
 */
export function remoteQueueFor(sessionId: string): RemoteQueueSeat | undefined {
  return seated?.owns(sessionId) ? seated : undefined;
}
