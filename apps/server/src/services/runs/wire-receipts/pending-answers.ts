/**
 * The answers the home owes another computer (spec `space-computer-contract`
 * §5.2 "Answers", §6.6; step W16, proofs D8 and D19), in `wire_pending_answers`.
 *
 * A person's answer to a remote run's native ask is written here before it
 * leaves, and deleted once the computer answers it. So an answer given while
 * the computer is away, lost to a drop, or met by a restart of the home is
 * sent when the computer is back, if its status still lists the ask under
 * the same boot. The write is the answer's gate: an answer that cannot be
 * written is refused.
 *
 * @module services/runs/wire-receipts/pending-answers
 */
import { and, eq } from 'drizzle-orm';
import { wirePendingAnswers, type Db } from '@dorkos/db';
import { WireTurnAnswerSchema, type WireTurnAnswer } from '@dorkos/shared/wire/turns';

/** Which answer: the computer record, the boot its status named, the run and the ask. */
export interface PendingAnswerKey {
  readonly hostId: string;
  readonly bootId: string;
  readonly runId: string;
  readonly askId: string;
}

/** One answer the home owes a computer. */
export interface PendingAnswer extends PendingAnswerKey {
  /** The digest of the exact input the card showed. */
  readonly inputDigest: string;
  /** The answer as it crosses. */
  readonly response: WireTurnAnswer;
  /** When the person gave it, epoch ms. */
  readonly givenAt: number;
}

/** The home's answers owed to other computers. */
export class PendingAnswers {
  /**
   * Read and write the machine store's table.
   *
   * @param db - The machine store.
   */
  constructor(private readonly db: Db) {}

  /**
   * Keep an answer before it is sent. Throws when it cannot be written, or an
   * answer for that ask is already kept: then the answer is refused.
   *
   * @param answer - The answer.
   */
  keep(answer: PendingAnswer): void {
    this.db
      .insert(wirePendingAnswers)
      .values({ ...answer, response: JSON.stringify(answer.response) })
      .run();
  }

  /**
   * Every answer owed to one computer, oldest first. A row whose response no
   * longer reads as an answer is dropped, never sent.
   *
   * @param hostId - The computer record's ULID.
   */
  of(hostId: string): PendingAnswer[] {
    const rows = this.db
      .select()
      .from(wirePendingAnswers)
      .where(eq(wirePendingAnswers.hostId, hostId))
      .all()
      .sort((a, b) => a.givenAt - b.givenAt);
    const kept: PendingAnswer[] = [];
    for (const row of rows) {
      const response = WireTurnAnswerSchema.safeParse(safeJson(row.response));
      if (response.success) kept.push({ ...row, response: response.data });
      else this.forget(row);
    }
    return kept;
  }

  /**
   * The computer answered it, or its ask is gone: it is owed no more.
   *
   * @param key - Which answer.
   */
  forget(key: PendingAnswerKey): void {
    this.db
      .delete(wirePendingAnswers)
      .where(
        and(
          eq(wirePendingAnswers.hostId, key.hostId),
          eq(wirePendingAnswers.bootId, key.bootId),
          eq(wirePendingAnswers.runId, key.runId),
          eq(wirePendingAnswers.askId, key.askId)
        )
      )
      .run();
  }
}

/** JSON, or `undefined` for text that is not. */
function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
