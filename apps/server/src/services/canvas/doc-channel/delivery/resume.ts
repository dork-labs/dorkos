/**
 * Bounded integrity checks of accepted page receipts. A page's accepted run is
 * handed over by the turn port (T11b), so nothing here wakes or starts it: this
 * only finds a receipt whose batch link is damaged and cancels it when its
 * source proves the authority gone, which ends its run in the same write.
 */
import {
  and,
  asc,
  eq,
  gt,
  isNull,
  or,
  canvasDocBatches,
  sessionMessageAcceptanceReceipts,
} from '@dorkos/db';
import type { DocBatchPumpOptions } from './pump.js';
import type { DocWarningCursor } from './warnings.js';
const RETRY_MS = 60000;
/** A keyset position in acceptance order. */
export interface DocRecoveryCursor {
  acceptedAt: string;
  id: string;
}
/** One bounded inspection page; the runner keeps its keysets and wraps at exhaustion. */
export interface DocRecoveryPage {
  nextEligibleAt: string | null;
  retryableFailures: number;
  integrityCursor?: DocRecoveryCursor;
  hasIntegrityMore: boolean;
  warningCursor?: DocWarningCursor;
  hasWarningMore?: boolean;
}
type Options = Pick<DocBatchPumpOptions, 'db' | 'admission' | 'now'>;
const receipts = sessionMessageAcceptanceReceipts;
const batches = canvasDocBatches;
const accepted = and(
  eq(receipts.sourceKind, 'document_event_batch'),
  eq(receipts.state, 'accepted')
);
const exactBatch = and(
  eq(batches.batchId, receipts.sourceId),
  eq(batches.generation, receipts.sourceGeneration),
  eq(batches.admissionReceiptId, receipts.id),
  eq(batches.status, 'accepted')
);
/** Inspect one page of accepted receipts whose batch link is damaged. Join damage alone grants no cancellation authority. */
export async function inspectAcceptedDocIntegrity(
  options: Options,
  integrityCursor?: DocRecoveryCursor,
  limit = 100
): Promise<DocRecoveryPage> {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100)
    throw new RangeError('Document recovery limit must be between 1 and 100.');
  if (
    integrityCursor &&
    (!integrityCursor.id ||
      !Number.isFinite(Date.parse(integrityCursor.acceptedAt)) ||
      new Date(integrityCursor.acceptedAt).toISOString() !== integrityCursor.acceptedAt)
  )
    throw new RangeError('Invalid document recovery cursor.');
  const result: DocRecoveryPage = {
    nextEligibleAt: null,
    retryableFailures: 0,
    hasIntegrityMore: false,
  };
  try {
    const damaged = options.db
      .select({ receipt: receipts })
      .from(receipts)
      .leftJoin(batches, exactBatch)
      .where(
        and(
          accepted,
          isNull(batches.batchId),
          integrityCursor
            ? or(
                gt(receipts.acceptedAt, integrityCursor.acceptedAt),
                and(
                  eq(receipts.acceptedAt, integrityCursor.acceptedAt),
                  gt(receipts.id, integrityCursor.id)
                )
              )
            : undefined
        )
      )
      .orderBy(asc(receipts.acceptedAt), asc(receipts.id))
      .limit(limit + 1)
      .all();
    result.hasIntegrityMore = damaged.length > limit;
    for (const { receipt } of damaged.slice(0, limit)) {
      result.integrityCursor = { acceptedAt: receipt.acceptedAt, id: receipt.id };
      try {
        await options.admission.acceptance.prepare(receipt.id);
        result.retryableFailures++;
      } catch (error) {
        try {
          if (options.admission.acceptance.isPreclaimRefusal(receipt.id, error)) {
            // Ends the receipt's run in the same write (T11b).
            options.admission.acceptance.cancel(receipt.id, 'document_recovery_authority_refused');
            continue;
          }
        } catch {
          /* Preserve uncertain integrity evidence for bounded retry. */
        }
        result.retryableFailures++;
      }
    }
  } catch {
    result.retryableFailures++;
  }
  const now = options.now().getTime();
  if (result.hasIntegrityMore) result.nextEligibleAt = new Date(now).toISOString();
  else if (result.retryableFailures) result.nextEligibleAt = new Date(now + RETRY_MS).toISOString();
  return result;
}
