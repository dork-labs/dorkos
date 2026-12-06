import { sql } from 'drizzle-orm';
import { check, index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

/** A private lease and its bounded first-attempt receipt, surviving an unstarted chat's removal. */
export const preparedChatStarts = sqliteTable(
  'prepared_chat_starts',
  {
    sessionId: text('session_id').primaryKey().notNull(),
    leaseId: text('lease_id').notNull().unique(),
    ownerAgentId: text('owner_agent_id').notNull(),
    ownerAgentPath: text('owner_agent_path').notNull(),
    boot: text('boot').notNull(),
    secretHash: text('secret_hash').notNull(),
    state: text('state', {
      enum: ['prepared', 'releasing', 'released', 'uncertain', 'canceled', 'expired', 'refused'],
    }).notNull(),
    plan: text('plan'),
    planHash: text('plan_hash'),
    settingsHash: text('settings_hash'),
    issuedAt: integer('issued_at').notNull(),
    admissionExpiresAt: integer('admission_expires_at').notNull(),
    attemptId: text('attempt_id').unique(),
    attemptedAt: integer('attempted_at'),
    terminalAt: integer('terminal_at'),
    retireAt: integer('retire_at'),
  },
  (t) => [
    index('prepared_chat_starts_retirement').on(t.retireAt),
    check('prepared_chat_starts_expiry', sql`${t.admissionExpiresAt} > ${t.issuedAt}`),
    check('prepared_chat_starts_hash', sql`length(${t.secretHash}) = 64`),
    check(
      'prepared_chat_starts_plan',
      sql`(${t.state} = 'prepared' AND ${t.plan} IS NOT NULL AND ${t.planHash} IS NOT NULL AND ${t.retireAt} IS NULL)
          OR (${t.state} <> 'prepared' AND ${t.plan} IS NULL AND ${t.planHash} IS NULL AND ${t.retireAt} IS NOT NULL)`
    ),
    check(
      'prepared_chat_starts_attempt',
      sql`(${t.attemptId} IS NULL) = (${t.attemptedAt} IS NULL)
           AND (${t.state} NOT IN ('releasing', 'released', 'uncertain') OR ${t.attemptId} IS NOT NULL)
           AND (${t.state} <> 'prepared' OR ${t.attemptId} IS NULL)`
    ),
  ]
);

/** The private lease store's persisted row. */
export type PreparedChatStart = typeof preparedChatStarts.$inferSelect;
