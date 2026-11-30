import { sql } from 'drizzle-orm';
import { check, index, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core';

/**
 * Who is working on what, among one owner's programs (DOR-5463): a session
 * outside DorkOS, holding its own API key, says "I have this ticket".
 *
 * One row per live claim. The primary key is the lock: all of one owner's
 * programs share one claim space, so two programs racing for one ticket both
 * insert and exactly one row lands. It is a claim space of its own: a program's
 * claim never blocks an agent's chat (`work_claims`), and a chat's never blocks
 * a program. A released, lapsed or ended claim is deleted; the work graph's
 * `claims` and `released` edges are its history. Advisory, like `work_claims`:
 * nothing outside the claim doors reads it to decide anything.
 *
 * No foreign key to `apikey`, on purpose: a key that goes leaves its claims for
 * the server to end with a `released` edge, so the history never loses a span.
 */
export const workProgramClaims = sqliteTable(
  'work_program_claims',
  {
    /** The account that owns the holding program: the claim space. */
    ownerAccountId: text('owner_account_id').notNull(),
    /** The ticket or pull request, in its canonical spelling, e.g. `DOR-1234` or `owner/repo#42`. */
    itemRef: text('item_ref').notNull(),
    /** The holding program: its API key's record id, never the key. */
    keyId: text('key_id').notNull(),
    /** What the program said it is doing, or NULL. Untrusted text, shown to the owner only. */
    note: text('note'),
    /** When it was claimed (ISO 8601). */
    claimedAt: text('claimed_at').notNull(),
    /** When the program last made a verified call (ISO 8601); a claim lapses past the idle limit. */
    lastSeenAt: text('last_seen_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.ownerAccountId, table.itemRef] }),
    index('work_program_claims_key_idx').on(table.keyId),
    check('work_program_claims_ref_length', sql`length(${table.itemRef}) BETWEEN 1 AND 300`),
    check('work_program_claims_key_length', sql`length(${table.keyId}) BETWEEN 1 AND 64`),
    check(
      'work_program_claims_note_length',
      sql`${table.note} IS NULL OR length(${table.note}) <= 200`
    ),
  ]
);

/** A row of {@link workProgramClaims}. */
export type WorkProgramClaimRow = typeof workProgramClaims.$inferSelect;
