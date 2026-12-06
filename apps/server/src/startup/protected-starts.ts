/**
 * Wire a protected source's start through the turn port (spec
 * `turns-survive-restarts` §4.7, T11b, DOR-5500): hand the space face to the
 * acceptance service, register the protected receipt's word source before
 * recovery's first pass, and upgrade what an earlier version left.
 *
 * Wiring only: what happens to a receipt is decided in
 * `services/conversations/private-messages/protected-starts.ts`.
 *
 * @module startup/protected-starts
 */
import { and, eq, inArray, sessionMessageAcceptanceReceipts, type Db } from '@dorkos/db';
import { logger } from '../lib/logger.js';
import type { SpaceTurnPort, WordSource } from '../services/runs/turn-port.js';
import { getRunRecord } from '../services/runs/index.js';
import type { PrivateSessionMessageAcceptanceService } from '../services/conversations/private-messages/acceptance.js';
import {
  PAGE_BATCH_SOURCE,
  PROTECTED_RECEIPT_SOURCE,
  protectedReceiptSource,
  saveProtectedRun,
  type ProtectedRunPort,
} from '../services/conversations/private-messages/protected-starts.js';
import type { MessageQueueStore } from '../services/session/message-queue-store.js';
import { turnFacts } from '../services/session/turn-port/facts.js';
import { lineCrossed, markLaunchDead } from '../services/session/turn-port/protected-line.js';

/** What {@link wireProtectedStarts} needs. */
export interface ProtectedStartsDeps {
  db: Db;
  acceptance: PrivateSessionMessageAcceptanceService;
  port: SpaceTurnPort;
  queue: MessageQueueStore | undefined;
  /** Whether a page's delivery runs, so a page's run may start. Absent, it always does. */
  pageHostRunning?: () => boolean;
  /** The clock, epoch ms. Injected by tests. */
  now?: () => number;
  /** Hand a waiting run over again now, not at its named time. Defaults to the run record's. */
  reopen?: (runId: string) => void;
}

/** What {@link wireProtectedStarts} hands back. */
export interface ProtectedStarts {
  /** Unregister the word sources. */
  unregister(): void;
  /**
   * A page's delivery started: each page run waiting for it is handed over
   * now, once, not at its backstop time.
   *
   * @returns How many runs were handed over again.
   */
  pageHostStarted(): number;
}

/**
 * Wire the protected receipt's starts through the port, then upgrade what an
 * earlier version left.
 *
 * @param deps - The store, the acceptance service, the space face and the queue.
 */
export function wireProtectedStarts(deps: ProtectedStartsDeps): ProtectedStarts {
  const { acceptance, port } = deps;
  const runs: ProtectedRunPort = {
    startProtected: (input) => port.startProtected(input),
    registerSource: (kind, source) => port.registerSource(kind, source as unknown as WordSource),
    cancelRun: (runId, why) => turnFacts()?.dispatcher.cancel(runId, why),
    outcomeUnknownAfterDeadBoot: (runId) =>
      turnFacts()?.dispatcher.outcomeUnknownAfterDeadBoot(runId) ?? false,
  };
  // One source serves both kinds: every hook finds its receipt by the run's own id.
  const source = protectedReceiptSource(acceptance, runs, deps.now, deps.pageHostRunning);
  const unregisters = [
    runs.registerSource(PROTECTED_RECEIPT_SOURCE, source),
    runs.registerSource(PAGE_BATCH_SOURCE, source),
  ];
  acceptance.protectedSave = (receipt) => saveProtectedRun(runs, receipt);
  acceptance.protectedEndRun = (runId, why) => endRun(port, runId, why);
  acceptance.protectedMoveRun = (runId, toChatKey) =>
    turnFacts()?.dispatcher.moveQueued(runId, toChatKey);
  try {
    upgradeQueuedReceipts(deps, runs);
  } catch (err) {
    logger.error('[private messages] could not upgrade receipts an earlier version queued', {
      error: err instanceof Error ? err.message : String(err),
    });
  }
  return {
    unregister: () => unregisters.forEach((off) => off()),
    pageHostStarted: () => wakePageRuns(deps),
  };
}

/**
 * End the run a receipt names, in the receipt's write: in doubt for
 * `outcome_unknown`, else cancelled. A launch short of the line is marked dead
 * first, so it gives the runtime nothing; one past the line is left to end.
 */
function endRun(port: SpaceTurnPort, runId: string, why: string): void {
  const feed = turnFacts()?.dispatcher;
  if (why === 'outcome_unknown') {
    feed?.outcomeUnknown(runId);
    return;
  }
  if (port.get(runId)?.status === 'starting') {
    if (lineCrossed(runId)) return;
    markLaunchDead(runId);
  }
  feed?.cancel(runId, why);
}

/** The run record's own hand-over again, due now. */
function reopenNow(runId: string): void {
  const record = getRunRecord();
  const run = record?.store.get(runId);
  if (run) record!.starts.reopen(run, 0);
}

/** Hand every page run waiting `source_deferred` over again now (§4.7, the runner's start). */
function wakePageRuns(deps: ProtectedStartsDeps): number {
  const accepted = deps.db
    .select({ runId: sessionMessageAcceptanceReceipts.queueMessageId })
    .from(sessionMessageAcceptanceReceipts)
    .where(
      and(
        eq(sessionMessageAcceptanceReceipts.state, 'accepted'),
        eq(sessionMessageAcceptanceReceipts.sourceKind, 'document_event_batch')
      )
    )
    .all();
  let woken = 0;
  for (const { runId } of accepted) {
    const run = deps.port.get(runId);
    if (run?.status !== 'queued' || run.waitReason !== 'source_deferred') continue;
    (deps.reopen ?? reopenNow)(runId);
    woken += 1;
  }
  return woken;
}

/**
 * The upgrade (§4.7, "The upgrade"): an earlier version left `accepted`
 * receipts of the four sources with a queue placeholder row and no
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
    .where(eq(sessionMessageAcceptanceReceipts.state, 'accepted'))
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
