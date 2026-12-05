import { sql } from 'drizzle-orm';
import { check, index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

/**
 * Space-side identity for a fresh extension start, moving with the run store
 * (DOR-5159). Kept across start expiration and chat rekey. There are no words,
 * leases or delivery attempts here. The turn outbox continues to own delivery.
 */
export const extensionStartIntents = sqliteTable(
  'extension_start_intents',
  {
    runId: text('run_id').primaryKey(),
    attempt: integer('attempt').notNull(),
    generation: text('generation').notNull(),
    spaceId: text('space_id').notNull(),
    computerId: text('computer_id').notNull(),
    sessionId: text('session_id').notNull(),
    extensionId: text('extension_id').notNull(),
    retirementReason: text('retirement_reason'),
    retirementBy: text('retirement_by'),
    pendingStopAt: text('pending_stop_at'),
    state: text('state', {
      enum: ['reserved', 'offered', 'retiring', 'revoked', 'consumed', 'withdrawn'],
    }).notNull(),
  },
  (t) => [
    index('extension_start_intents_by_state').on(t.spaceId, t.state, t.runId),
    index('extension_start_intents_pending_stop')
      .on(t.spaceId, t.runId)
      .where(sql`${t.pendingStopAt} IS NOT NULL`),
    uniqueIndex('extension_start_intents_live_chat')
      .on(t.spaceId, t.sessionId)
      .where(sql`${t.state} <> 'revoked'`),
    check('extension_start_intents_attempt', sql`${t.attempt} = 1`),
    check(
      'extension_start_intents_state',
      sql`${t.state} IN ('reserved', 'offered', 'retiring', 'revoked', 'consumed', 'withdrawn')`
    ),
  ]
);
