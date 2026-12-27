/**
 * A card's reason (`turn-power/mark-record/card-reason.ts`) as its row keeps it, and as each reader gets it.
 *
 * A reason that can't be stored or read back is `unknown`, so it never costs the card. Names (an
 * app, a host, a repo, a server) go only to a reader the caller says may have them: the person's
 * live event and the person's own read (`operatorAudience`). Every other reader, and every
 * surface that doesn't ask, gets the kinds alone.
 *
 * What the card may offer is worked out here each time the person reads what waits, from what the
 * row kept beside the reason (`turn-power/mark-record/card-offers.ts`). Failing to costs the offers,
 * never the card.
 *
 * @module services/core/approvals/model/stored-mark-reason
 */
import {
  StoredApprovalMarkReasonSchema,
  type ApprovalMarkRead,
  type ApprovalAskLess,
  type ApprovalMarkOffer,
  type ApprovalMarkReason,
  type RaisedMarkReason,
  type StoredMarkHold,
} from '@dorkos/shared/approval-schemas';
import { logger } from '../../../../lib/logger.js';
import { withServiceAction } from '../approval-storable.js';

/** The stored form of "can't tell". */
const UNKNOWN_STORED = JSON.stringify({ v: 1, reason: { kind: 'unknown' } });

/**
 * A reason as the row keeps it, checked against its shape; `null` for a card nothing outside
 * caused. What its offers are worked out from is kept with it. Never throws.
 *
 * @param raised - The reason the card was raised with, if any.
 */
export function storableMarkReason(raised: RaisedMarkReason | undefined): string | null {
  if (raised === undefined) return null;
  try {
    const { hold, ...reason } = raised;
    const checked = StoredApprovalMarkReasonSchema.safeParse(
      hold === undefined ? { v: 1, reason } : { v: 2, reason, hold }
    );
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

/** Works out what a card may offer now, from what its row kept (`offersNow` in `card-offers.ts`). */
export type MarkOffersNow = (
  hold: StoredMarkHold,
  agentPath: string | undefined,
  raisedAt: string
) => ApprovalMarkOffer[];

/** The stored columns a card's offers are worked out from. */
interface MarkOffersRow {
  markReason: string | null;
  requestedByPath: string | null;
  createdAt: string;
}

/**
 * What a row's card may offer now, as a card field, or nothing when it offers nothing: a card with
 * no kept hold, one from before offers were kept, or a failure to tell. Never throws.
 *
 * @param row - The stored approval.
 * @param offersNow - How the offers are worked out; none in a boot without it.
 */
export function withAskLess(
  row: MarkOffersRow,
  offersNow: MarkOffersNow | undefined
): { askLess?: ApprovalAskLess } {
  if (row.markReason === null || !offersNow) return {};
  try {
    const stored = StoredApprovalMarkReasonSchema.safeParse(JSON.parse(row.markReason));
    if (!stored.success || stored.data.v !== 2 || !stored.data.hold) return {};
    const offers = offersNow(stored.data.hold, row.requestedByPath ?? undefined, row.createdAt);
    return offers.length > 0 ? { askLess: { offers } } : {};
  } catch (err) {
    logger.warn('[approvals] could not work out what a card may offer; it offers nothing', {
      err: err instanceof Error ? err.message : String(err),
    });
    return {};
  }
}
