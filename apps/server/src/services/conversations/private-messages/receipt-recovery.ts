/**
 * Boot recovery for private-message receipts a previous boot left open (`dispatching` or
 * `turn_started`): each moves to `outcome_unknown` and is never replayed.
 *
 * One receipt per transaction, and nothing thrown. This runs at boot, and a single stale receipt
 * (its connector event already expired and swept) once made recovery throw, which stopped DorkOS
 * starting on every later start. A receipt its source refuses is closed on its own; one that
 * can't be written at all is logged and left for the next boot.
 *
 * @module services/conversations/private-messages/receipt-recovery
 */
import {
  and,
  eq,
  inArray,
  sessionMessageAcceptanceReceipts,
  type DbTransaction,
  type SessionMessageAcceptanceReceipt,
} from '@dorkos/db';
import { logger } from '../../../lib/logger.js';
import type { MessageQueueStore } from '../../session/turn-port/index.js';
import { requireSynchronous } from './synchronous-source.js';
import { quarantinePrivateRow } from './private-runs.js';
import type { PrivateSessionMessageSourceAdapter } from './source-types.js';

/** What recovery needs from the acceptance service. */
export interface ReceiptRecoveryDeps {
  /** Runs one write in a transaction (the acceptance service's own document transaction). */
  transact: <T>(work: (tx: DbTransaction) => T) => T;
  queue: MessageQueueStore;
  adapters: ReadonlyMap<string, PrivateSessionMessageSourceAdapter>;
  now: () => Date;
  endRun?: (runId: string, why: string) => void;
}

const REASON = 'server_restarted_after_dispatch_claim';

/**
 * Settle every receipt in `rows` as `outcome_unknown`, each on its own.
 *
 * @param deps - The database, queue, source adapters and clock.
 * @param rows - Receipts an earlier boot left open.
 * @returns How many receipts moved.
 */
export function recoverOpenReceipts(
  deps: ReceiptRecoveryDeps,
  rows: readonly SessionMessageAcceptanceReceipt[]
): number {
  let changed = 0;
  for (const row of rows) {
    try {
      changed += recoverOne(deps, row, true);
    } catch (err) {
      logger.warn(
        '[PrivateMessages] could not settle a receipt with its source; closing it alone',
        {
          receiptId: row.id,
          sourceKind: row.sourceKind,
          error: err instanceof Error ? err.message : String(err),
        }
      );
      try {
        changed += recoverOne(deps, row, false);
      } catch (again) {
        logger.error('[PrivateMessages] could not close a receipt left open by an earlier boot', {
          receiptId: row.id,
          error: again instanceof Error ? again.message : String(again),
        });
      }
    }
  }
  return changed;
}

/** One receipt in its own transaction; `withSource` false closes it without its adapter. */
function recoverOne(
  deps: ReceiptRecoveryDeps,
  row: SessionMessageAcceptanceReceipt,
  withSource: boolean
): number {
  return deps.transact((tx) => {
    quarantinePrivateRow(deps.queue, row.queueMessageId, tx);
    if (withSource)
      requireSynchronous(
        // A degraded boot may omit a fixed source: quarantine, never fabricating its authority.
        deps.adapters
          .get(row.sourceKind)
          ?.onOutcomeUnknown?.(tx, row, REASON, deps.now().toISOString())
      );
    const changed = tx
      .update(sessionMessageAcceptanceReceipts)
      .set({
        state: 'outcome_unknown',
        cancellationCode: REASON,
        settledAt: deps.now().toISOString(),
      })
      .where(
        and(
          eq(sessionMessageAcceptanceReceipts.id, row.id),
          inArray(sessionMessageAcceptanceReceipts.state, ['dispatching', 'turn_started'])
        )
      )
      .run().changes;
    deps.endRun?.(row.queueMessageId, 'outcome_unknown');
    return changed;
  });
}
