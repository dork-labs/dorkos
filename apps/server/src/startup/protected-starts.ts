/**
 * Wire a protected source's start through the turn port (spec
 * `turns-survive-restarts` §4.7, T11b, DOR-5500): hand the space face to the
 * acceptance service, register the protected receipt's word source before
 * recovery's first pass, and upgrade what an earlier version left.
 *
 * Wiring only: what happens to a receipt is decided in
 * `services/session/private-messages/protected-starts.ts`.
 *
 * @module startup/protected-starts
 */
import { and, eq, inArray, ne, sessionMessageAcceptanceReceipts, type Db } from '@dorkos/db';
import { logger } from '../lib/logger.js';
import type { SpaceTurnPort, WordSource } from '../services/runs/turn-port.js';
import type { PrivateSessionMessageAcceptanceService } from '../services/session/private-messages/acceptance.js';
import {
  PROTECTED_RECEIPT_SOURCE,
  protectedReceiptSource,
  saveProtectedRun,
  type ProtectedRunPort,
} from '../services/session/private-messages/protected-starts.js';
import type { MessageQueueStore } from '../services/session/message-queue-store.js';
import { turnFacts } from '../services/session/turn-port/facts.js';

/** What {@link wireProtectedStarts} needs. */
export interface ProtectedStartsDeps {
  db: Db;
  acceptance: PrivateSessionMessageAcceptanceService;
  port: SpaceTurnPort;
  queue: MessageQueueStore | undefined;
}

/**
 * Wire the protected receipt's starts through the port, then upgrade what an
 * earlier version left.
 *
 * @param deps - The store, the acceptance service, the space face and the queue.
 * @returns A function that unregisters the word source.
 */
export function wireProtectedStarts(deps: ProtectedStartsDeps): () => void {
  const { db, acceptance, port } = deps;
  const runs: ProtectedRunPort = {
    startProtected: (input) => port.startProtected(input),
    registerSource: (kind, source) => port.registerSource(kind, source as unknown as WordSource),
    cancelRun: (runId, why) => turnFacts()?.dispatcher.cancel(runId, why),
    outcomeUnknownAfterDeadBoot: (runId) =>
      turnFacts()?.dispatcher.outcomeUnknownAfterDeadBoot(runId) ?? false,
  };
  const unregister = runs.registerSource(
    PROTECTED_RECEIPT_SOURCE,
    protectedReceiptSource(acceptance, runs, db)
  );
  acceptance.protectedSave = (receipt) => saveProtectedRun(runs, receipt);
  try {
    upgradeQueuedReceipts(deps, runs);
  } catch (err) {
    logger.error('[private messages] could not upgrade receipts an earlier version queued', {
      error: err instanceof Error ? err.message : String(err),
    });
  }
  return unregister;
}

/**
 * The upgrade (§4.7, "The upgrade"): an earlier version left `accepted`
 * receipts of the three sources with a queue placeholder row and no
 * `start_turn`. Each gets a protected run and its start, and its row goes, in
 * one transaction. The receipt then names the new run; the run the row had is
 * ended with the row (`removed`), and no source hook reads it, since every hook
 * finds its receipt by the run's own id. A receipt whose row is already gone is
 * cancelled (`accepted_queue_missing`), as adoption cancelled it. Runs after
 * `recoverUnobservedAttempts` and before the worker's first pass.
 *
 * @param deps - The store, the acceptance service, the space face and the queue.
 * @param runs - The space face, as the source reads it.
 * @returns How many receipts were upgraded.
 */
export function upgradeQueuedReceipts(
  deps: ProtectedStartsDeps,
  runs: Pick<ProtectedRunPort, 'startProtected'>
): number {
  const { db, acceptance, port, queue } = deps;
  const waiting = db
    .select()
    .from(sessionMessageAcceptanceReceipts)
    .where(
      and(
        eq(sessionMessageAcceptanceReceipts.state, 'accepted'),
        ne(sessionMessageAcceptanceReceipts.sourceKind, 'document_event_batch')
      )
    )
    .all();
  let upgraded = 0;
  for (const receipt of waiting) {
    // Already a protected run's receipt: its `queue_message_id` names the run.
    if (port.get(receipt.queueMessageId)) continue;
    const row = queue?.get(receipt.queueMessageId);
    if (!row) {
      acceptance.cancel(receipt.id, 'accepted_queue_missing');
      continue;
    }
    db.transaction((tx) => {
      const runId = saveProtectedRun(runs, receipt);
      tx.update(sessionMessageAcceptanceReceipts)
        .set({ queueMessageId: runId })
        .where(
          and(
            eq(sessionMessageAcceptanceReceipts.id, receipt.id),
            inArray(sessionMessageAcceptanceReceipts.state, ['accepted'])
          )
        )
        .run();
      queue?.remove(row.id, tx, 'removed');
    });
    upgraded += 1;
  }
  if (upgraded > 0) logger.info('[private messages] upgraded queued receipts', { upgraded });
  return upgraded;
}
