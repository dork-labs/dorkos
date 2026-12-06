/** Source-owned movement of an accepted protected receipt, never a new admission. */
import { requireSynchronous } from './synchronous-source.js';
import {
  and,
  eq,
  sessionMessageAcceptanceReceipts,
  type Db,
  type DbTransaction,
  type SessionMessageAcceptanceReceipt,
} from '@dorkos/db';

/** The caller validates source authority and supplies its exact canonical digest. */
export function rebindAcceptedReceipt(
  tx: DbTransaction,
  receiptId: string,
  fromSessionId: string,
  toSessionId: string,
  validate: (receipt: SessionMessageAcceptanceReceipt) => string | undefined
): boolean {
  const receipt = tx
    .select()
    .from(sessionMessageAcceptanceReceipts)
    .where(eq(sessionMessageAcceptanceReceipts.id, receiptId))
    .get();
  if (!receipt || receipt.state !== 'accepted' || receipt.sessionId !== fromSessionId) return false;
  const digest = requireSynchronous(validate(receipt));
  if (!digest) return false;
  return (
    tx
      .update(sessionMessageAcceptanceReceipts)
      .set({ sessionId: toSessionId, originAuthorityDigest: digest })
      .where(
        and(
          eq(sessionMessageAcceptanceReceipts.id, receiptId),
          eq(sessionMessageAcceptanceReceipts.state, 'accepted'),
          eq(sessionMessageAcceptanceReceipts.sessionId, fromSessionId),
          eq(sessionMessageAcceptanceReceipts.originAuthorityDigest, receipt.originAuthorityDigest)
        )
      )
      .run().changes === 1
  );
}

/**
 * Give a claim back (T11b, spec `turns-survive-restarts` §4.7): `dispatching`
 * back to `accepted`, its attempt cleared, so the next hand-over makes a new
 * claim with every check made again. Made only on the computer's own answer
 * that the runtime was not given the words; a missing answer never gives a
 * claim back. Runs inside the caller's transaction when there is one.
 *
 * @param db - The machine store.
 * @param receiptId - The receipt.
 * @returns Whether a claim was given back.
 */
export function giveBackClaim(db: Db | DbTransaction, receiptId: string): boolean {
  return (
    db
      .update(sessionMessageAcceptanceReceipts)
      .set({
        state: 'accepted',
        dispatchAttemptId: null,
        dispatchBootEpoch: null,
        dispatchClaimedAt: null,
      })
      .where(
        and(
          eq(sessionMessageAcceptanceReceipts.id, receiptId),
          eq(sessionMessageAcceptanceReceipts.state, 'dispatching')
        )
      )
      .run().changes === 1
  );
}
