import { index, sqliteTable, text } from 'drizzle-orm/sqlite-core';

/**
 * A chat that continues another chat on another runtime (ADR `261130-135004`,
 * spec `chat-continues-on-another-runtime` §5): one row per new chat.
 *
 * A chat never changes runtime. Going on elsewhere starts a new chat, and this
 * row is the one record of where it came from: the old chat's "Continued on"
 * line and the new chat's "Continued from" line are both drawn from it.
 *
 * Space data, kept beside this computer's session metadata for now; its move to
 * the space store is a ticket of its own (ADR `261122-173853`).
 *
 * `seed` is the summary of the old chat a move saves for the new chat's first
 * turn. It is written with the row, and it MOVES into that turn's saved start
 * in the transaction that takes it, so it is sent once and a restart keeps it
 * either way: a person's first message there takes it (`why = 'person'`), and
 * an automatic move (`account_out`, DOR-5190) takes it in the transaction that
 * moves the agent's waiting run into the new chat. NULL once taken: a link that
 * still holds its seed is a move that has not started. A first message
 * cancelled before its turn puts it back, and only the run that took it can.
 *
 * Both chat ids follow a rekey: a new chat's id can be replaced by its
 * runtime's own, and a person can continue a new chat before it has sent
 * anything. The row outlives the old chat being deleted: it then says the old
 * chat is gone.
 */
export const chatLinks = sqliteTable(
  'chat_links',
  {
    /** The new chat's canonical id. */
    toSessionId: text('to_session_id').primaryKey(),
    /** The chat it continues. */
    fromSessionId: text('from_session_id').notNull(),
    /** Why it moved: a person asked, or the account ran out. */
    why: text('why', { enum: ['person', 'account_out'] }).notNull(),
    /** The old chat's runtime. */
    fromRuntime: text('from_runtime').notNull(),
    /** The new chat's runtime. */
    toRuntime: text('to_runtime').notNull(),
    /** When it moved, ISO 8601. */
    createdAt: text('created_at').notNull(),
    /** The person who asked, or NULL when DorkOS moved it (`why` says so). */
    createdBy: text('created_by'),
    /** The summary waiting for the new chat's first message, or NULL. */
    seed: text('seed'),
    /**
     * The run that took the seed: the one run whose cancel before its turn
     * puts the seed back. NULL before the take, and once it is back.
     */
    seedTakenBy: text('seed_taken_by'),
  },
  (t) => ({
    /** The old chat's line reads its newest link and counts the rest. */
    byFrom: index('chat_links_from_idx').on(t.fromSessionId, t.createdAt),
  })
);

/** A row of {@link chatLinks}. */
export type ChatLinkRow = typeof chatLinks.$inferSelect;
/** An insertable row of {@link chatLinks}. */
export type NewChatLinkRow = typeof chatLinks.$inferInsert;
