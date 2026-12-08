import { check, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { sql } from 'drizzle-orm';

/**
 * The highest "sign everyone out" counter a hub has applied
 * (`services/core/hub/hub-sessions-end.ts`). One row at most, keyed `hub`.
 *
 * It lives in the same database as the sign-in sessions and API keys, and is
 * written in the same transaction that deletes them, so the counter and the
 * deletion are kept or lost together: a counter that says "applied" always
 * means every session it ended is gone. The counter only rises.
 */
export const hubSessionsEnd = sqliteTable(
  'hub_sessions_end',
  {
    /** Always `hub`: one row. */
    id: text('id').primaryKey(),
    /** The counter last applied. */
    appliedEpoch: integer('applied_epoch').notNull(),
    /** When it was applied (ISO 8601). */
    appliedAt: text('applied_at').notNull(),
    /**
     * When the exposure may have started, as the service said (ISO 8601), or
     * NULL when it gave no time, which means it may have started at any time.
     */
    exposureSince: text('exposure_since'),
    /**
     * The secrets saved since then, by kind, provider and time only (a JSON
     * list), worked out once when the counter was applied and sent with every
     * confirmation after.
     */
    secretsListed: text('secrets_listed').notNull().default('[]'),
  },
  (table) => [
    check('hub_sessions_end_one_row', sql`${table.id} = 'hub'`),
    check('hub_sessions_end_epoch_nonnegative', sql`${table.appliedEpoch} >= 0`),
  ]
);
