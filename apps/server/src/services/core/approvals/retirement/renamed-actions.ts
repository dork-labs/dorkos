/** Exact obsolete-action retirement; activation belongs to the atomic capability cutover. */
import { and, approvals, eq, inArray, isNull, type Db } from '@dorkos/db';
import type { ApprovalRow } from '../approval-card.js';
import type { ApprovalBinding } from '../approval-service.js';
import { CLEARED_REQUEST_TEXT } from '../../../../lib/approvals/cleared-request-text.js';

type Settle = (approvalId: string) => void;
/** A caller must return a tokenless fresh-ask instruction, never create a replacement approval. */
export interface RenamedApprovalRetry {
  code: 'APPROVAL_ACTION_RENAMED';
  approvalId: string;
}

function endRow(db: Db, id: string, exactIds: readonly string[], now: number): boolean {
  // This operation publishes immediately after the write; a caller cannot roll that write back.
  if (db.$client.inTransaction)
    throw new Error('Obsolete approval retirement requires a committed SQLite connection.');
  return (
    db
      .update(approvals)
      .set({
        consumedAt: new Date(now).toISOString(),
        // Ordinary expiry is strict (>), so even a same-millisecond subscriber sees this ending.
        expiresAt: new Date(now - 1).toISOString(),
        ...CLEARED_REQUEST_TEXT,
      })
      .where(
        and(
          eq(approvals.id, id),
          inArray(approvals.capabilityId, [...exactIds]),
          inArray(approvals.state, ['pending', 'granted']),
          isNull(approvals.consumedAt)
        )
      )
      .run().changes === 1
  );
}

/** End only unspent pending/granted rows of the supplied exact old IDs; retry is a no-op. */
export function retireRenamedActionApprovals(
  db: Db,
  exactIds: readonly string[],
  settle: Settle,
  now: () => number = Date.now
): number {
  if (exactIds.length === 0) return 0;
  const rows = db
    .select({ id: approvals.id })
    .from(approvals)
    .where(
      and(
        inArray(approvals.capabilityId, [...exactIds]),
        inArray(approvals.state, ['pending', 'granted']),
        isNull(approvals.consumedAt)
      )
    )
    .all();
  let retired = 0;
  for (const row of rows) {
    if (!endRow(db, row.id, exactIds, now())) continue;
    settle(row.id);
    retired += 1;
  }
  return retired;
}

function matches(row: ApprovalRow, binding: ApprovalBinding, exactIds: readonly string[]) {
  return (
    exactIds.includes(row.capabilityId) &&
    row.capabilityId === binding.capabilityId &&
    row.inputHash === binding.inputHash &&
    (row.authorityBindingDigest ?? undefined) === binding.authorityBindingDigest &&
    (row.state === 'pending' || row.state === 'granted')
  );
}

/**
 * Classify the ORIGINAL action binding only; this never authorizes or rebinds a new action.
 * Future cutover callers must construct that original classification from their known mapping.
 */
export function retireRenamedApprovalRetry(
  db: Db,
  row: ApprovalRow | undefined,
  binding: ApprovalBinding,
  exactIds: readonly string[],
  settle: Settle,
  now: () => number = Date.now
): RenamedApprovalRetry | undefined {
  if (!row || !matches(row, binding, exactIds)) return undefined;
  if (!row.consumedAt) {
    if (endRow(db, row.id, exactIds, now())) settle(row.id);
    else {
      const current = db.select().from(approvals).where(eq(approvals.id, row.id)).get();
      if (!current || !matches(current, binding, exactIds)) return undefined;
      if (!current.consumedAt) throw new Error('Obsolete approval retirement did not commit.');
    }
  }
  return { code: 'APPROVAL_ACTION_RENAMED', approvalId: row.id };
}
