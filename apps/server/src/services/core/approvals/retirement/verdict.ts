/** Stored verdict projection; an explicit retirement is checked against the committed row. */
import { approvals, eq, type Db } from '@dorkos/db';
import type { ApprovalRow } from '../approval-card.js';
import type { ApprovalVerdictDelivery } from '../approval-service.js';

/** Whether a row's decision window has closed. The boundary instant is still live. */
export function isApprovalExpired(row: ApprovalRow): boolean {
  return Date.now() > new Date(row.expiresAt).getTime();
}

/**
 * Whether a card still waits for an answer: nobody decided it and its window is open, whether or
 * not the call that asked is still running. Undefined when the id is no card's.
 *
 * @param db - The database.
 * @param approvalId - The card.
 */
export function approvalStillOpen(db: Db, approvalId: string): boolean | undefined {
  const row = db.select().from(approvals).where(eq(approvals.id, approvalId)).get();
  return row && row.state === 'pending' && row.consumedAt === null && !isApprovalExpired(row);
}

/** Read the stored decision, or the end of a permission explicitly retired by a rename. */
export function approvalVerdictDelivery(
  db: Db,
  approvalId: string,
  retirement?: 'action_renamed'
): ApprovalVerdictDelivery | undefined {
  const row = db.select().from(approvals).where(eq(approvals.id, approvalId)).get();
  if (!row) return undefined;
  if (!row.requestingSessionId) return undefined;
  if (
    retirement === 'action_renamed' &&
    (!row.consumedAt ||
      (row.state !== 'pending' && row.state !== 'granted') ||
      !isApprovalExpired(row))
  )
    return undefined;

  // The column is `notNull` and `request` always writes the registry title or
  // the capability id, so this can only be blank on a hand-edited row. Falling
  // back beats rendering `Request: ` at a person's security decision — the id
  // is always meaningful, an empty line never is.
  const capabilityTitle = row.capabilityTitle.trim() || row.capabilityId;

  // The usable approval ended through expiry or retirement. A retirement may
  // follow an earlier person decision; the ending does not rewrite that history.
  // Without that explicit retirement, the historical verdict stays the person's decision.
  if (row.state === 'pending' || retirement === 'action_renamed') {
    if (!isApprovalExpired(row)) return undefined;
    return {
      sessionId: row.requestingSessionId,
      ...(row.requestingCwd ? { cwd: row.requestingCwd } : {}),
      verdict: {
        approvalId: row.id,
        capabilityTitle,
        outcome: 'expired',
        ...(retirement ? { retirement } : {}),
        // The deadline itself, not the moment the sweep noticed it: the sweep's
        // cadence is an implementation detail and must not leak into what the
        // agent is told happened.
        endedAt: row.expiresAt,
      },
    };
  }

  if (row.state !== 'granted' && row.state !== 'denied') return undefined;
  return {
    sessionId: row.requestingSessionId,
    ...(row.requestingCwd ? { cwd: row.requestingCwd } : {}),
    verdict: {
      approvalId: row.id,
      capabilityTitle,
      outcome: row.state,
      // `decidedAt` is written in the same statement that sets `state`, so a
      // decided row always has one; the fallback keeps a hand-edited row from
      // rendering the word `undefined` into a security block.
      endedAt: row.decidedAt ?? row.createdAt,
      ...(row.state === 'denied' && row.denyReason ? { denyReason: row.denyReason } : {}),
    },
  };
}
