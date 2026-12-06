import { sql } from 'drizzle-orm';
import {
  check,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';

/** The destination computer's durable result for one offered extension chat. */
export const extensionStartReceipts = sqliteTable(
  'extension_start_receipts',
  {
    /** The chat id in the offer, kept even if its runtime later gives it another id. */
    sessionId: text('session_id').notNull(),
    generation: text('generation').notNull(),
    spaceId: text('space_id').notNull(),
    computerId: text('computer_id').notNull(),
    extensionId: text('extension_id').notNull(),
    runId: text('run_id').notNull(),
    attempt: integer('attempt').notNull(),
    state: text('state', { enum: ['offered', 'revoked', 'consumed'] }).notNull(),
    /** Null when the first send did not participate in the rowless launch decision. */
    firstSend: text('first_send', { enum: ['ready', 'attempted', 'withdrawn'] }),
    stopReceipt: text('stop_receipt', { mode: 'json' }),
  },
  (t) => [
    primaryKey({ columns: [t.sessionId, t.generation] }),
    uniqueIndex('extension_start_receipts_live_chat')
      .on(t.sessionId)
      .where(sql`${t.state} IN ('offered', 'consumed')`),
    check('extension_start_receipts_state', sql`${t.state} IN ('offered', 'revoked', 'consumed')`),
    check(
      'extension_start_receipts_send',
      sql`${t.firstSend} IS NULL OR (${t.state} = 'consumed' AND ${t.firstSend} IN ('ready', 'attempted', 'withdrawn'))`
    ),
    check(
      'extension_start_receipts_stop',
      sql`${t.stopReceipt} IS NULL OR (${t.state} = 'consumed' AND json_valid(${t.stopReceipt}))`
    ),
    check(
      'extension_start_receipts_attempt',
      sql`typeof(${t.attempt}) = 'integer' AND ${t.attempt} > 0`
    ),
  ]
);
