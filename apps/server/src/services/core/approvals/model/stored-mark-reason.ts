/**
 * A card's reason (`turn-power/mark-record/card-reason.ts`) as its row keeps it, and as each reader gets it.
 *
 * A reason that can't be stored or read back is `unknown`, so it never costs the card. Names (an
 * app, a host, a repo, a server) go only to a reader the caller says may have them: the person's
 * live event and the person's own read (`operatorAudience`). Every other reader, and every
 * surface that doesn't ask, gets the kinds alone.
 *
 * @module services/core/approvals/model/stored-mark-reason
 */
import {
  StoredApprovalMarkReasonSchema,
  type ApprovalMarkRead,
  type ApprovalMarkReason,
} from '@dorkos/shared/approval-schemas';
import { withServiceAction } from '../approval-storable.js';

/** The stored form of "can't tell". */
const UNKNOWN_STORED = JSON.stringify({ v: 1, reason: { kind: 'unknown' } });

/**
 * A reason as the row keeps it, checked against its shape; `null` for a card nothing outside
 * caused. Never throws.
 *
 * @param reason - The reason the card was raised with, if any.
 */
export function storableMarkReason(reason: ApprovalMarkReason | undefined): string | null {
  if (reason === undefined) return null;
  try {
    const checked = StoredApprovalMarkReasonSchema.safeParse({ v: 1, reason });
    return checked.success ? JSON.stringify(checked.data) : UNKNOWN_STORED;
  } catch {
    return UNKNOWN_STORED;
  }
}

/** The stored columns a card's reason is read from. */
interface MarkReasonRow {
  markReason: string | null;
  serviceAction: string | null;
}

/** The row's reason with its names, or `undefined` for a card nothing outside caused. */
function storedReason(row: MarkReasonRow): ApprovalMarkReason | undefined {
  if (row.markReason === null) {
    // A card from before the column can say outside words caused it, but never which.
    const kept = withServiceAction(row.serviceAction).serviceAction?.keptCardBecause;
    return kept === 'outside-words' ? { kind: 'unknown' } : undefined;
  }
  try {
    const stored = StoredApprovalMarkReasonSchema.safeParse(JSON.parse(row.markReason));
    return stored.success ? stored.data.reason : { kind: 'unknown' };
  } catch {
    return { kind: 'unknown' };
  }
}

/** A reason with every name taken out, each read left as its kind. */
function withoutNames(reason: ApprovalMarkReason): ApprovalMarkReason {
  if (reason.kind !== 'reads') return reason;
  return {
    ...reason,
    reads: reason.reads.map(({ kind }) => ({ kind }) as ApprovalMarkRead),
  };
}

/**
 * A row's reason as a card field, or nothing for a card nothing outside caused.
 *
 * @param row - The stored approval.
 * @param names - Whether this reader may have the names in it.
 */
export function withMarkReason(
  row: MarkReasonRow,
  names: boolean
): { markReason?: ApprovalMarkReason } {
  const reason = storedReason(row);
  if (!reason) return {};
  return { markReason: names ? reason : withoutNames(reason) };
}
