/**
 * Recovering queue rows this process did not accept, so they run: rows a
 * previous process left behind, each wrapped in a pending entry by its
 * existing id. Here too: which rows it must leave alone, and how often one may
 * fail to start before it is given up (DOR-3287).
 *
 * @module services/session/message-dispatcher/adopt
 */
import { isExtensionClientId } from '@dorkos/shared/extension-id';
import crypto from 'node:crypto';
import type { AgentRuntime, MessageOpts } from '@dorkos/shared/agent-runtime';
import { newDispatchId } from '../../../lib/identity/dispatch-id.js';
import { getMessageQueueStore, setQueuedWaitingOn } from '../message-queue-store.js';
import type { SessionStateProjector } from '../session-state-projector.js';
import { primaryOf, queueKeyOf } from '../resolution/session-key-registry.js';
import { emitQueueUpdate } from '../queue-stream-events.js';
import { ROOMS, SESSIONS } from '../../../config/constants.js';
import { logger } from '../../../lib/logger.js';
import { runInDispatch } from '../../../lib/dispatch-context.js';
import { recordDispatchEnd, recordDispatchStart } from '../../telemetry/dispatch-buffers.js';
import { isChatClientId } from '@dorkos/shared/chat-client-id';
import { emitLifecycle, launching, pending } from './state.js';
import { parkDispatch, unwatchedSettle } from './park.js';
import { schedulePump } from './pump.js';
import { isPersonWindowClientId } from '../person-window-client-id.js';
import { awaitsPersonSend } from './pause-hold.js';
import { adoptRun } from './run-feed.js';
import { sentOverADayAgo } from './slot-hold.js';
import { launchGateHolds } from '../turn-port/launch-gate.js';
import { wordsFromOrigin } from '../origin/turn-origin.js';
import type {
  DispatchMessageOpts,
  DispatchPlan,
  MessageDispatchResult,
  WaitReasonOf,
} from './types.js';

/** Inputs for {@link adoptQueuedMessages}. */
export interface AdoptQueuedMessagesOpts {
  /** Either id a caller might hold for the session (request uuid or canonical). */
  sessionId: string;
  /** The session's projector — the gate the pump reads before it releases anything. */
  projector: SessionStateProjector;
  /** The runtime an adopted message's turn will run on. */
  runtime: AgentRuntime;
  /** Working directory for the recovered turns, when the caller knows it. */
  cwd?: string;
  /** The agent identity a room-bound recovered turn runs as. */
  forAgent?: string;
  /** Folders a room-bound recovered turn may reach beyond its cwd. */
  additionalDirectories?: MessageOpts['additionalDirectories'];
  /**
   * Adopt only rows another chat sent (DOR-4327). A sweep or a resume runs those,
   * which nobody is watching; a person's own row waits in their composer and runs
   * when they next send.
   */
  onlyFromChats?: boolean;
  /**
   * With {@link onlyFromChats}, a mini app's rows too (`extension:` lock
   * identity): nobody is watching those either, and a restart must not leave
   * one waiting in an idle chat (DOR-5232).
   */
  orFromApps?: boolean;
  /**
   * What a row's turn waits for, for a resume nobody pressed Send for: a person's
   * row a pause held before a restart, or one sent over a day ago, is left for
   * their Send.
   */
  waitReasonOf?: WaitReasonOf;
}

/**
 * Recover older rows before a new dispatch joins the queue. Another chat may
 * recover peer messages, but cannot press Send for a person's held words.
 *
 * @param opts - The new dispatch's sender and the queue recovery context
 */
export function adoptMessagesForDispatch(
  opts: AdoptQueuedMessagesOpts &
    Pick<DispatchMessageOpts, 'clientId' | 'whenBusy' | 'disposition' | 'turnStarter'>
): MessageDispatchResult | undefined {
  adoptQueuedMessages({ ...opts, onlyFromChats: isChatClientId(opts.clientId) });
  // A timer that refuses to wait must not jump an older peer's accepted message.
  // Adoption armed it above; let the pump deliver it before a later timer tick.
  if (
    opts.turnStarter === 'agent' &&
    opts.whenBusy &&
    opts.whenBusy !== 'queue' &&
    getMessageQueueStore()
      ?.list(queueKeyOf(opts.sessionId))
      .some((row) => isChatClientId(row.enqueuedBy))
  ) {
    return {
      accepted: false,
      queued: false,
      outcome: {
        messageId: crypto.randomUUID(),
        requested: opts.disposition ?? 'queue',
        applied: 'queue',
      },
      queuePosition: 0,
    };
  }
}

/**
 * Take ownership of queue rows this process did not accept, so they run.
 *
 * A row that survives a restart is INERT on its own: the row is still there and
 * a snapshot still reports it, but the in-memory entry the pump releases died
 * with the old process, and nothing recreates it. The person is shown their
 * message waiting for a turn that will never come.
 *
 * This ADOPTS each surviving row **by its existing id** — same row, same
 * position, same words, same `enqueuedBy` — and wraps a pending entry around it
 * so the next turn boundary pumps it exactly as if this process had accepted it.
 * It deliberately does NOT re-offer them through {@link dispatchMessage}: that
 * would enqueue a fresh row beside every original and hand the person their
 * queue twice, which is the one failure worse than the queue not running at all.
 *
 * Idempotent by construction — a row this process is already carrying is
 * skipped, whether it is waiting ({@link pending}) or already on its way out
 * ({@link launching}) — so it is safe to call on every dispatch, which is what
 * makes recovery automatic rather than something a caller has to remember. Both
 * halves are load-bearing: a row is briefly in NEITHER the pending set nor the
 * store's rear-view while its turn assembles its context, and adopting there
 * sends somebody's message twice.
 *
 * Ends by giving the queue a chance to move: an idle session with rows on disk
 * has nothing else coming that would ever start them. Unless the launch gate
 * holds the chat (§7.5): the rows wait parked, and the gate's clearing wakes
 * the pump.
 *
 * @param opts - The session, its projector, and the runtime to run on
 * @returns How many rows were newly adopted
 */
export function adoptQueuedMessages(opts: AdoptQueuedMessagesOpts): number {
  const store = getMessageQueueStore();
  if (!store) return 0;
  const sessionKey = primaryOf(opts.sessionId);
  const rows = store.list(queueKeyOf(opts.sessionId));
  let adopted = 0;
  let swept = 0;
  for (const row of rows) {
    if (pending.has(row.id) || launching.has(row.id)) continue;
    // A person's row a pause held waits in their composer for their Send, so
    // no other dispatch may press it for them after a resume. Any other person
    // row (queued behind a busy turn, then a restart) is adopted and runs.
    if (awaitsPersonSend(row.id)) continue;
    if (isPersonWindowClientId(row.enqueuedBy) && opts.waitReasonOf?.(row.id) === 'paused')
      continue;
    const typed = !isChatClientId(row.enqueuedBy) && !isExtensionClientId(row.enqueuedBy);
    if (opts.waitReasonOf && typed && sentOverADayAgo(row)) continue;
    if (
      opts.onlyFromChats &&
      !isChatClientId(row.enqueuedBy) &&
      !(opts.orFromApps && isExtensionClientId(row.enqueuedBy))
    )
      continue;
    // A protected source's row (T11b, F85) is an earlier version's placeholder, left only when the
    // boot upgrade stopped before moving it to a run: it waits for the next boot's upgrade, and
    // its placeholder text never runs as an ordinary turn.
    if (isPrivateSourceRow(row.enqueuedBy)) continue;
    // **A row a ROOM left behind is swept, never adopted** (DOR-1242). A room's
    // trigger gets no row any more, but rows written by earlier builds are still
    // on disk, and adoption would re-arm one as an ordinary `whenBusy: 'queue'`
    // plan: a prompt from a conversation that ended days ago, fired into a
    // session with no collector listening, and shown in that person's composer
    // on the way. Nobody is left to want it, so the honest recovery is to remove
    // it.
    //
    // The lock identity is the only thing that can distinguish these, which is
    // why it is a shared constant rather than a room import. It also bounds what
    // this can clean up: a `whenBusy: 'refuse'` UI action enqueues under the
    // PERSON's own client id, indistinguishable from something they typed, so
    // those legacy rows are left alone rather than guessed at.
    if (row.enqueuedBy === ROOMS.CLIENT_ID) {
      if (store.remove(row.id)) swept += 1;
      continue;
    }
    // The dispatch that accepted this row belonged to a process that is gone,
    // and its id went with it. Adoption is a new dispatch — its own id, its own
    // origin — because the alternative is a turn that appears in the log under
    // whichever unrelated caller happened to trigger the adoption sweep, or
    // under nothing at all.
    const dispatchId = newDispatchId();
    recordDispatchStart({ dispatchId, origin: 'queue-recovery', sessionId: sessionKey });
    // The run its acceptance wrote, or one for a row an earlier build queued.
    const runId = adoptRun(opts.sessionId, row.id);
    const plan: DispatchPlan = {
      sessionId: opts.sessionId,
      sessionKey,
      clientId: row.enqueuedBy,
      content: row.content,
      messageId: row.id,
      ...(runId !== undefined ? { runId } : {}),
      projector: opts.projector,
      runtime: opts.runtime,
      budgetMs: SESSIONS.LOCK_TTL_MS,
      startedWaitingAt: Date.now(),
      // A recovered row is somebody's words with nobody left to retype them, so
      // it queues rather than being dropped if its first launch is refused.
      whenBusy: 'queue',
      // Its sender was told this was accepted by a process that no longer
      // exists, which is the strongest form of the reason the `'queue'` above
      // gives: there is nobody left to retype it.
      answered: true,
      // A recovered row is a row by definition, and somebody's words: it waits
      // as long as the queue waits.
      transient: false,
      recovered: true,
      turn: {
        ...(opts.cwd !== undefined ? { cwd: opts.cwd } : {}),
        ...(opts.forAgent !== undefined ? { forAgent: opts.forAgent } : {}),
        ...(opts.additionalDirectories !== undefined
          ? { additionalDirectories: opts.additionalDirectories }
          : {}),
        ...(row.context !== null ? { context: row.context } : {}),
        ...(row.packageCommand ? { packageCommand: row.packageCommand } : {}),
        // What started it still says whose words these are, for a row an earlier build queued too.
        ...(row.originKind !== null ? { wordsFrom: wordsFromOrigin(row.originKind) } : {}),
        // A to-do's turn kept its power only in the process that queued it (DOR-3088, Must 4):
        // recovered, it runs at the stranger's bound and unattended, never at the chat's own mode.
        ...(row.enqueuedBy === 'todos'
          ? { permissionCeiling: 'runtime-default' as const, unattended: true }
          : {}),
        // Nobody is holding a request open for this one, so the buffer entry
        // would otherwise never be closed out.
        onSettled: (outcome) =>
          recordDispatchEnd(dispatchId, outcome === 'failed' ? 'failed' : 'answered'),
      },
    };
    // Parked INSIDE the scope, so the snapshot `parkDispatch` takes is this
    // recovery dispatch's rather than the caller's — an adoption triggered by
    // somebody else's `dispatchMessage` must not put its turn under that
    // person's id.
    runInDispatch({ dispatchId, origin: 'queue-recovery' }, () =>
      parkDispatch(plan, unwatchedSettle(plan))
    );
    adopted += 1;
  }
  if (swept > 0) {
    // The queue really changed, so every window watching it has to be told —
    // otherwise a ghost row stays drawn in somebody's composer until something
    // else happens to move the queue.
    emitQueueUpdate(queueKeyOf(opts.sessionId));
    logger.info('[MessageDispatcher] swept room triggers an earlier build had persisted', {
      sessionId: sessionKey,
      rows: swept,
    });
  }
  // Parked, but not pumped while the launch gate holds the chat (spec
  // `turns-survive-restarts` §7.5): its clearing wakes the pump.
  if (adopted > 0 && !launchGateHolds(sessionKey)) schedulePump(sessionKey);
  return adopted;
}

// A protected source's row is named as plain data (`enqueued_by`), so recovery can
// leave it alone without reading the receipts table (spec `turns-survive-restarts`
// §4.7, T11b, F85). Since T11b no version writes one: a row left is an earlier
// version's, waiting for the boot upgrade to move it to a run. Its text is only a
// placeholder, so it must never run as an ordinary turn.

/** The four protected source kinds, as a queue row's lock identity names them. */
const PRIVATE_SOURCE_ROW_KINDS = [
  'connector_event',
  'connector_agent_request',
  'room_handoff_terminal',
  'document_event_batch',
] as const;

/** One of {@link PRIVATE_SOURCE_ROW_KINDS}. */
export type PrivateSourceRowKind = (typeof PRIVATE_SOURCE_ROW_KINDS)[number];

const ROW_IDS = new Set(PRIVATE_SOURCE_ROW_KINDS.map((kind) => privateSourceRowId(kind)));

/**
 * The lock identity a protected source's queue row is written under.
 *
 * @param kind - The source's kind.
 */
export function privateSourceRowId(kind: PrivateSourceRowKind): `system:${PrivateSourceRowKind}` {
  return `system:${kind}`;
}

/**
 * Whether a queue row is a protected source's placeholder, by who queued it.
 *
 * @param enqueuedBy - The row's lock identity.
 */
function isPrivateSourceRow(enqueuedBy: string): boolean {
  return ROW_IDS.has(enqueuedBy as `system:${PrivateSourceRowKind}`);
}

/**
 * How many times a recovered row may fail to start before it is given up (DOR-3287).
 *
 * @internal Exported for testing.
 */
export const RECOVERED_START_TRIES = 3;

/** Failed starts of recovered rows, by row id; kept across adoptions, cleared once one runs. */
const recoveryFailures = new Map<string, number>();

/**
 * Count one failed start of a recovered row. Rows this process accepted itself
 * are never counted: their sender is still here to see the failure.
 *
 * @param plan - The message whose start failed
 */
export function countRecoveredFailure(plan: DispatchPlan): void {
  if (!plan.recovered) return;
  recoveryFailures.set(plan.messageId, (recoveryFailures.get(plan.messageId) ?? 0) + 1);
}

/**
 * Forget a row's failed starts: its turn began.
 *
 * @param messageId - The row
 */
export function clearRecoveredFailures(messageId: string): void {
  recoveryFailures.delete(messageId);
}

/**
 * Forget every row's failed starts.
 *
 * @internal Exported for testing only, through `resetMessageDispatcher`.
 */
export function forgetRecoveredFailures(): void {
  recoveryFailures.clear();
}

/**
 * Give up on a recovered row that has failed to start {@link RECOVERED_START_TRIES}
 * times: take it off the queue and tell its sender it will not run. Without this
 * a row whose chat was deleted while the server was down retries, and warns, on
 * every health tick for the life of the process.
 *
 * @param plan - The message about to start, or whose start just failed
 * @returns True when it was given up, so the caller neither launches nor re-parks it
 */
export function giveUpIfSpent(plan: DispatchPlan): boolean {
  if (!plan.recovered || (recoveryFailures.get(plan.messageId) ?? 0) < RECOVERED_START_TRIES) {
    return false;
  }
  recoveryFailures.delete(plan.messageId);
  pending.delete(plan.messageId);
  setQueuedWaitingOn(plan.messageId, undefined);
  // Its run is cancelled with the row: from `queued` before a launch, from `starting` after one.
  if (getMessageQueueStore()?.remove(plan.messageId, undefined, 'cancelled')) {
    emitQueueUpdate(plan.sessionKey);
  }
  logger.warn('[MessageDispatcher] gave up on a recovered message that kept failing to start', {
    sessionId: plan.sessionKey,
    messageId: plan.messageId,
    tries: RECOVERED_START_TRIES,
  });
  emitLifecycle({ phase: 'dropped', messageId: plan.messageId, reason: 'session_gone' });
  plan.turn.onSettled?.('failed');
  return true;
}
