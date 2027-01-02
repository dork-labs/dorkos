/**
 * The answer to an approval whose chat can't be told of it, because that chat
 * takes no more turns (spec `space-computer-contract` §9; step W20). The run
 * that would have told it ends, and the person gets one card instead
 * (`runs/remote-runs/left-behind.ts`).
 *
 * Nobody is left to use a yes nobody has used, so it is spent in the write
 * that ends that run: its token and a reissue both get nothing afterwards.
 * Only then may the card say that nothing ran. The delivery claim
 * (`notifiedAt`) stays taken: a claim given back would tell the chat again.
 *
 * @module services/core/approvals/retirement/untold-answers
 */
import { and, approvals, eq, isNull, type Db } from '@dorkos/db';
import { isAgentRaiseCard } from '../agent-raise/agent-raise-cards.js';
import { settleApproval } from '../approval-settle.js';

/** What ending an untold answer needs of the approvals. */
export interface UntoldAnswers {
  /**
   * Spend a yes nobody has used, inside the caller's transaction. Its other
   * cards retire once that has committed.
   *
   * @param approvalId - The approval.
   * @returns Whether this call spent it; `false` for any other answer, and for an agent's
   *   own raise, which the person's yes runs by itself (`agent-raise-cards.ts`).
   */
  spendUnused(approvalId: string): boolean;
  /**
   * Record that a chat was never told how its approval ended.
   *
   * @param answer - The approval, its stored title and how it ended.
   */
  record(answer: { approvalId: string; title: string; ended: string }): void;
}

/** The audit line for an answer its chat was never told. */
export interface UntoldAnswerLine {
  source: { surface: 'system' };
  action: 'approval.untold';
  operation: 'modify';
  outcome: 'ok';
  target: { type: 'approval'; id: string; name: string };
  change: { field: 'ending'; after: string }[];
  summary: string;
}

/**
 * Build {@link UntoldAnswers} over the approvals' table.
 *
 * @param db - The database the approvals and the run record share.
 * @param audit - Writes a line to the audit trail (`recordAudit`), handed in at startup.
 */
export function createUntoldAnswers(
  db: Db,
  audit: (line: UntoldAnswerLine) => void
): UntoldAnswers {
  const rowOf = (approvalId: string) =>
    db.select().from(approvals).where(eq(approvals.id, approvalId)).get();
  return {
    spendUnused(approvalId) {
      if (isAgentRaiseCard(rowOf(approvalId)?.capabilityId)) return false;
      const consumedAt = new Date().toISOString();
      const spent = db
        .update(approvals)
        .set({ consumedAt })
        .where(
          and(
            eq(approvals.id, approvalId),
            eq(approvals.state, 'granted'),
            isNull(approvals.consumedAt)
          )
        )
        .run();
      if (spent.changes !== 1) return false;
      // After the transaction, which is synchronous; one that rolled back left the row unspent.
      queueMicrotask(() => {
        if (rowOf(approvalId)?.consumedAt === consumedAt) settleApproval(approvalId, 'consumed');
      });
      return true;
    },
    record({ approvalId, title, ended }) {
      audit({
        source: { surface: 'system' },
        action: 'approval.untold',
        operation: 'modify',
        outcome: 'ok',
        target: { type: 'approval', id: approvalId, name: title },
        change: [{ field: 'ending', after: ended }],
        summary: `The chat that asked was never told how its request ended: ${title}`,
      });
    },
  };
}
