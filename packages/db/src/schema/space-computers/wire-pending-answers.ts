/**
 * A person's answers to another computer's native asks, kept on the home until
 * the computer has applied them (spec `space-computer-contract` §5.2
 * "Answers", §6.6; step W16, proofs D8 and D19).
 *
 * A row is written before the answer leaves, so an answer given while the
 * computer is away, or lost to a drop, or met by a restart of the home, is
 * sent once the computer is back, if its status still lists the ask under
 * the same boot. It is deleted once the computer answers it. A status of
 * another boot means the computer restarted: the ask is gone, and the row
 * with it. A row that cannot be written means the answer is refused.
 *
 * Keyed as the home keys the card it answers: the computer record, the boot
 * its status named, the run and the ask. The response is the one-time yes or
 * no that crosses the wire (`WireTurnAnswerSchema`), never a standing yes or
 * a name.
 *
 * Space data, kept in the machine store of the private space's home until the
 * space store holds it (ADR `261122-173853`).
 *
 * @module db/schema/space-computers/wire-pending-answers
 */
import { integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core';

/** One answer the home owes another computer. */
export const wirePendingAnswers = sqliteTable(
  'wire_pending_answers',
  {
    /** The computer record's ULID. */
    hostId: text('host_id').notNull(),
    /** The boot whose status listed the ask. */
    bootId: text('boot_id').notNull(),
    /** The run the ask is under. */
    runId: text('run_id').notNull(),
    /** The ask's id on that computer. */
    askId: text('ask_id').notNull(),
    /** The digest of the exact input the card showed. */
    inputDigest: text('input_digest').notNull(),
    /** The answer as it crosses, as JSON. */
    response: text('response').notNull(),
    /** When the person gave it, epoch ms. */
    givenAt: integer('given_at').notNull(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.hostId, t.bootId, t.runId, t.askId] }),
  })
);

/** One row of {@link wirePendingAnswers}. */
export type WirePendingAnswerRow = typeof wirePendingAnswers.$inferSelect;
