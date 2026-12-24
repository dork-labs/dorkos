/**
 * The words that wait on the home for a chat bound to another computer (spec
 * `space-computer-contract` §6.4; step W15): `remote_chat_queue`. The home
 * keeps the queue; the computer is sent one run at a time and queues
 * nothing. Served through the same queue API and `queue_update` stream as a
 * Mac's `session_message_queue` (`session/resolution/session-key-registry.ts`), so a person
 * sees, edits, moves and removes these rows as on a Mac.
 *
 * A row is `queued` while it waits, `in_turn` once its run has `started`
 * (hidden from the list and its edits), deleted with `delivered`, and
 * `restored` when its run ended `lost_contact`: a draft, listed and flagged,
 * never sent by itself.
 *
 * @module services/runs/remote-runs/remote-chat-queue
 */
import type { QueuedMessage } from '@dorkos/shared/schemas';
import {
  and,
  asc,
  eq,
  inArray,
  remoteChatQueue,
  type Db,
  type RemoteChatQueueRow,
} from '@dorkos/db';

/** The gap between neighbours' positions, so a move rarely renumbers. */
const POSITION_STEP = 1000;

/** Where a moved row lands: before or after another row of the same chat. */
type MoveTarget = { before: string } | { after: string };

/** The rows a person sees: waiting, and restored drafts. */
const SHOWN = ['queued', 'restored'] as const;

/** A remote chat's waiting rows, on the home. */
export class RemoteChatQueue {
  /**
   * Keep the rows in one database.
   *
   * @param db - The machine store.
   * @param now - The clock, epoch ms.
   */
  constructor(
    private readonly db: Db,
    private readonly now: () => number = Date.now
  ) {}

  /**
   * Put words in line at the end of the chat's queue.
   *
   * @param row - The row's id (its run's `queue_message_id`), its chat, its words and window.
   */
  enqueue(row: { id: string; sessionId: string; content: string; clientMessageId?: string }): void {
    const last = this.rowsOf(row.sessionId, ['queued', 'in_turn', 'restored']).at(-1);
    this.db
      .insert(remoteChatQueue)
      .values({
        id: row.id,
        sessionId: row.sessionId,
        position: (last?.position ?? 0) + POSITION_STEP,
        content: row.content,
        clientMessageId: row.clientMessageId ?? null,
        state: 'queued',
        createdAt: this.now(),
      })
      .onConflictDoNothing()
      .run();
  }

  /**
   * The chat's queue as every window sees it, head first.
   *
   * @param sessionId - The chat.
   */
  list(sessionId: string): QueuedMessage[] {
    return this.rowsOf(sessionId, SHOWN).map(toQueued);
  }

  /**
   * Reword a waiting row, move it, or both; `undefined` when the chat has no
   * such waiting row, or the move names an anchor it does not have.
   *
   * @param sessionId - The chat.
   * @param messageId - The row.
   * @param edit - New words, a move, or both.
   */
  edit(
    sessionId: string,
    messageId: string,
    edit: { content?: string; move?: MoveTarget }
  ): QueuedMessage | undefined {
    const rows = this.rowsOf(sessionId, ['queued']);
    const row = rows.find((r) => r.id === messageId);
    if (!row) return undefined;
    if (edit.move) {
      // A chat's queue is short: the whole line is written in its new order.
      const anchorId = 'before' in edit.move ? edit.move.before : edit.move.after;
      const order = rows.filter((r) => r.id !== messageId);
      const at = order.findIndex((r) => r.id === anchorId);
      if (at < 0) return undefined;
      order.splice('before' in edit.move ? at : at + 1, 0, row);
      order.forEach((r, i) => {
        this.db
          .update(remoteChatQueue)
          .set({ position: (i + 1) * POSITION_STEP })
          .where(eq(remoteChatQueue.id, r.id))
          .run();
      });
    }
    if (edit.content !== undefined) {
      this.db
        .update(remoteChatQueue)
        .set({ content: edit.content })
        .where(eq(remoteChatQueue.id, messageId))
        .run();
    }
    return toQueued(this.get(messageId)!);
  }

  /**
   * Take a waiting row or a restored draft off the chat's queue.
   *
   * @param sessionId - The chat.
   * @param messageId - The row.
   */
  remove(sessionId: string, messageId: string): QueuedMessage | undefined {
    const row = this.rowsOf(sessionId, SHOWN).find((r) => r.id === messageId);
    if (!row) return undefined;
    this.db.delete(remoteChatQueue).where(eq(remoteChatQueue.id, messageId)).run();
    return toQueued(row);
  }

  /**
   * Empty the chat's queue (a person's Stop), head first.
   *
   * @param sessionId - The chat.
   */
  clear(sessionId: string): QueuedMessage[] {
    const rows = this.rowsOf(sessionId, SHOWN);
    if (rows.length > 0) {
      this.db
        .delete(remoteChatQueue)
        .where(
          inArray(
            remoteChatQueue.id,
            rows.map((r) => r.id)
          )
        )
        .run();
    }
    return rows.map(toQueued);
  }

  /**
   * The run holding this row started: hidden from the list until it is delivered.
   *
   * @param messageId - The row.
   */
  markInTurn(messageId: string): void {
    this.setState(messageId, 'in_turn');
  }

  /**
   * The run holding this row ended `lost_contact`: the words come back as a draft.
   *
   * @param messageId - The row.
   */
  markRestored(messageId: string): void {
    this.setState(messageId, 'restored');
  }

  /**
   * The run's words reached the agent: the row is done.
   *
   * @param messageId - The row.
   */
  delivered(messageId: string): void {
    this.db.delete(remoteChatQueue).where(eq(remoteChatQueue.id, messageId)).run();
  }

  /**
   * One row, whatever its state.
   *
   * @param messageId - The row.
   */
  get(messageId: string): RemoteChatQueueRow | undefined {
    return this.db.select().from(remoteChatQueue).where(eq(remoteChatQueue.id, messageId)).get();
  }

  private setState(messageId: string, state: RemoteChatQueueRow['state']): void {
    this.db.update(remoteChatQueue).set({ state }).where(eq(remoteChatQueue.id, messageId)).run();
  }

  private rowsOf(
    sessionId: string,
    states: readonly RemoteChatQueueRow['state'][]
  ): RemoteChatQueueRow[] {
    return this.db
      .select()
      .from(remoteChatQueue)
      .where(
        and(eq(remoteChatQueue.sessionId, sessionId), inArray(remoteChatQueue.state, [...states]))
      )
      .orderBy(asc(remoteChatQueue.position))
      .all();
  }
}

/** A row as the queue API shows it. */
function toQueued(row: RemoteChatQueueRow): QueuedMessage {
  return {
    id: row.id,
    content: row.content,
    disposition: 'queue',
    enqueuedAt: row.createdAt,
    enqueuedBy: row.clientMessageId ?? '',
    ...(row.state === 'restored' ? { restored: true } : {}),
  };
}
