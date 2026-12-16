/**
 * An agent computer's outbox (spec `space-computer-contract` §7.2, step W14):
 * every run fact and record it made that its home has not answered yet.
 *
 * Computer data: it lives on the computer that made the entries and survives
 * that computer's restarts, each entry keeping the boot that made it. Entries
 * go to the home in the order they were made, one at a time per run, and an
 * entry is deleted once the home answers it. Nothing here is dropped for
 * size: past the bound the computer's status says it is full, and its runs
 * wait. Only `apps/server/src/services/core/session-relay/wire-clients/outbox/`
 * reads or writes it.
 *
 * @module db/schema/space-computers/computer-outbox
 */
import { sql } from 'drizzle-orm';
import { check, index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

/** One fact or record waiting for its home's answer. */
export const computerOutbox = sqliteTable(
  'computer_outbox',
  {
    /** The entry's own id, a ULID; the id it is sent under, every time. */
    id: text('id').primaryKey(),
    /** The boot that made it, a ULID. */
    bootId: text('boot_id').notNull(),
    /** The run it belongs to; entries with no run keep their own order. */
    runId: text('run_id'),
    /** `fact` (sent as `run.fact`) or `record` (sent as `records.put`). */
    kind: text('kind', { enum: ['fact', 'record'] }).notNull(),
    /** The fact or record, as JSON. */
    body: text('body').notNull(),
    /** The body's size in UTF-8 bytes, for the bound. */
    bytes: integer('bytes').notNull(),
    /** When it was made (ms). */
    createdAt: integer('created_at').notNull(),
  },
  (t) => [
    index('computer_outbox_run_idx').on(t.runId, t.id),
    check('computer_outbox_kind', sql`${t.kind} IN ('fact', 'record')`),
  ]
);
