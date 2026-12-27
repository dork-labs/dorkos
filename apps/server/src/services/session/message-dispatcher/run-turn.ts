/**
 * Where a launched turn's words are, step by step, and the run record beside
 * them (spec `turns-survive-restarts` §4.3, §4.7; DOR-5159).
 *
 * At `turn_start` the row is no longer deleted: it is kept, out of line
 * (`in_turn`), while the run is `started`. When the runtime's first event
 * arrives it has the words: the row is deleted and the run is `running`. At
 * settle the run is `ended`, and a row still kept (the turn ended before the
 * runtime read it) is deleted with it. Each of those is one transaction over
 * the queue row and its run, so a restart between any two loses nothing and
 * doubles nothing.
 *
 * With no run record wired, the rows move exactly the same way.
 *
 * @module services/session/message-dispatcher/run-turn
 */
import { logError, logger } from '../../../lib/logger.js';
import { PackageCommandUnavailableError } from '@dorkos/shared/agent-runtime';
import { getMessageQueueStore } from '../message-queue-store.js';
import { queueKeyOf } from '../resolution/session-key-registry.js';
import { TURN_NO_ANSWER, type TurnRefusal } from '../launch/turn-not-started.js';
import { runAgentOf } from '../turn-port/index.js';
import { restoreDraftRow } from '../turn-port/restart-rows.js';
import { folderAgentField } from '../turn-port/facts.js';
import { failureLine } from '../turn-port/failure-line.js';
import { feedRun, reportRun, reportStart, startNotSaved } from './run-feed.js';
import type { DispatchPlan } from './types.js';

/**
 * Run `fn` in one queue-store transaction, or as it is when no store is wired.
 *
 * @param fn - The writes.
 */
function together(fn: () => void): void {
  const store = getMessageQueueStore();
  if (store) store.atomically(fn);
  else fn();
}

/** How a turn whose start could not be saved settles: it never ran, so its run is cancelled. */
export const NEVER_STARTED: TurnRefusal = 'start-not-recorded';

/** How a turn a person stopped before its words went out settles: its run is stopped, not refused. */
const STOPPED: TurnRefusal = 'stopped-before-start';

/** Their rows, when the full disk refused the delete too: removed with the next turn's start. */
const neverStartedRows = new Set<string>();

/**
 * `turn_start`: the run is `started` (7, or 4 and 7 for a run still
 * `queued`) and its row is kept out of line, in one transaction.
 *
 * @param plan - The message whose turn started
 * @param seq - The `seq` of the turn's `turn_start`
 * @throws When the start could not be saved, so the turn must not run.
 */
export function recordTurnStart(plan: DispatchPlan, seq: number): void {
  together(() => {
    if (plan.runId !== undefined) {
      // The same folder the turn's DorkOS tools are bound to (`tools.agentPath`), so the run's
      // agent and its tool binding's agent are always one agent.
      const agentId = runAgentOf(plan.turn.forAgent);
      // A turn dispatched as an agent whose id no lookup resolves records no agent, and its run
      // falls back to "agent unknown": say so, so that fallback stays rare and visible.
      if (plan.turn.forAgent !== undefined && agentId === undefined) {
        logger.warn('[runs] a dispatched run could not record its agent', { runId: plan.runId });
      }
      reportStart({
        kind: 'started',
        runId: plan.runId,
        sessionId: queueKeyOf(plan.sessionId),
        openedBy: 'caller',
        runtime: plan.runtime.type,
        runtimeTurnRef: seq,
        ...(plan.turn.launchWarnings?.length ? { warnings: plan.turn.launchWarnings } : {}),
        ...(agentId !== undefined ? { agentId } : {}),
        ...folderAgentField(plan.projector.cwd ?? plan.turn.cwd),
      });
    }
    getMessageQueueStore()?.markInTurn(plan.messageId);
    for (const id of neverStartedRows) getMessageQueueStore()?.remove(id);
  });
  neverStartedRows.clear();
}

/**
 * The runtime's first event for the turn: it has the words (transition 10).
 *
 * @param plan - The message
 * @param deleteRow - False while a pause may still put the row back
 */
export function recordTurnDelivered(plan: DispatchPlan, deleteRow: boolean): void {
  together(() => {
    if (plan.runId !== undefined) reportRun({ kind: 'delivered', runId: plan.runId });
    if (deleteRow && getMessageQueueStore()?.get(plan.messageId)?.inTurn === true) {
      getMessageQueueStore()?.remove(plan.messageId);
    }
  });
}

/** Retire the selected row before the native request can accept it independently. */
export function takeSelectedCommandRow(messageId: string): void {
  try {
    const store = getMessageQueueStore();
    const row = store?.get(messageId);
    const choice = row?.packageCommand;
    if (
      row?.inTurn &&
      choice &&
      choice !== 'invalid' &&
      choice.explicitlySelected &&
      store?.remove(messageId)
    )
      return;
  } catch {
    // A failed queue write stops the handoff before it can reach the sidecar.
  }
  throw new PackageCommandUnavailableError();
}

/**
 * The turn settled: the run is `ended` (11 or 12) with the ending its
 * `turn_end` recorded, else with this settle's, and a row the runtime never
 * read is deleted with it. A confirmed refusal of an explicit command choice
 * gives that row back as a draft (§6.2).
 *
 * @param plan - The message
 * @param outcome - How the turn settled
 * @param reason - The runtime's words when it refused the turn
 * @param restoreCommand - Runtime positively refused this exact picker choice before dispatch
 */
export function recordTurnSettled(
  plan: DispatchPlan,
  outcome: 'ok' | 'failed',
  reason: string | undefined,
  restoreCommand = false
): void {
  if (reason === NEVER_STARTED) {
    // The chat already said so. Its row goes too, or it would run later unasked.
    if (plan.runId !== undefined) {
      startNotSaved(plan.runId);
      // Saved after all, and something after it failed: the run ends instead.
      reportRun({ kind: 'ended', runId: plan.runId, ending: 'refused', refusal: reason });
    }
    try {
      getMessageQueueStore()?.remove(plan.messageId);
    } catch (err) {
      neverStartedRows.add(plan.messageId);
      logger.warn('[MessageDispatcher] a message whose start was not saved is still queued', {
        messageId: plan.messageId,
        ...logError(err),
      });
    }
    return;
  }
  const stopped = reason === STOPPED;
  const refused =
    reason !== undefined && reason !== TURN_NO_ANSWER && reason.length > 0 && !stopped;
  const ending = stopped
    ? 'stopped'
    : refused
      ? 'refused'
      : outcome === 'ok'
        ? 'completed'
        : 'failed';
  // A failed turn's line, from the error its projector last held (§3.4.1).
  const failure =
    ending === 'failed' ? failureLine(plan.projector.getStatus().lastError) : undefined;
  together(() => {
    if (plan.runId !== undefined) {
      reportRun({
        kind: 'ended',
        runId: plan.runId,
        ending,
        ...(stopped ? { interrupted: true as const } : {}),
        ...(refused ? { refusal: reason } : {}),
        ...(failure !== undefined ? { failure } : {}),
      });
    }
    const store = getMessageQueueStore();
    const row = store?.get(plan.messageId);
    if (!row?.inTurn) return;
    if (restoreCommand) restoreDraftRow(plan.sessionId, row.id);
    else store?.remove(row.id);
  });
}

/**
 * A pause refused a turn that had started: its run goes back to `queued`
 * (14, or 15 once delivered) and its kept row back in line, in one
 * transaction. The caller then holds the row as any paused row is held.
 *
 * @param plan - The message whose turn the pause refused
 */
export function putBackForPause(plan: DispatchPlan): void {
  together(() => {
    feedRun(plan, 'pause cut', (feed, runId) => feed.pauseCut(runId));
    const store = getMessageQueueStore();
    const row = store?.get(plan.messageId);
    if (store && row?.inTurn) store.restore(queueKeyOf(plan.sessionKey), row);
  });
}
