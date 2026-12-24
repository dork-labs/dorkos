/**
 * The words that wait on the home for a chat bound to another computer (spec
 * `space-computer-contract` §6.4; step W15). The home keeps the queue: these
 * rows are served through the same queue API and `queue_update` stream as
 * `session_message_queue`, so a person sees, edits, moves and removes them as
 * on a Mac. The computer is sent one run at a time and queues nothing.
 *
 * A row goes `in_turn` at `started` and is deleted with `delivered`; a run
 * that ends `lost_contact` turns its row `restored`, a draft that is never
 * sent by itself.
 *
 * Space data, kept in the machine store of the private space's home until the
 * space store holds it (ADR `261122-173853`).
 *
 * @module db/schema/space-computers/remote-chat-queue
 */
import { sql } from 'drizzle-orm';
import { check, index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

/** Where a row's words are. */
export const REMOTE_CHAT_QUEUE_STATES = ['queued', 'in_turn', 'restored'] as const;

const list = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(', '));

/** One waiting message of a remote chat. */
export const remoteChatQueue = sqliteTable(
  'remote_chat_queue',
  {
    /** The message id; the run's `queue_message_id` points at it. */
    id: text('id').primaryKey(),
    /** The chat, by its canonical id. */
    sessionId: text('session_id').notNull(),
    /** Its place in the chat's line. */
    position: integer('position').notNull(),
    /** The person's words, as sent. */
    content: text('content').notNull(),
    /** The id the sending window gave it, when it gave one. */
    clientMessageId: text('client_message_id'),
    /** One of {@link REMOTE_CHAT_QUEUE_STATES}. */
    state: text('state', { enum: REMOTE_CHAT_QUEUE_STATES }).notNull().default('queued'),
    /** Epoch ms. */
    createdAt: integer('created_at').notNull(),
  },
  (t) => ({
    bySession: index('remote_chat_queue_session_idx').on(t.sessionId, t.position),
    stateCheck: check(
      'remote_chat_queue_state',
      sql`${t.state} in (${list(REMOTE_CHAT_QUEUE_STATES)})`
    ),
  })
);

/** One row of {@link remoteChatQueue}. */
export type RemoteChatQueueRow = typeof remoteChatQueue.$inferSelect;
