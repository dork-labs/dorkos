/**
 * The pump that moves a session's queue: when it runs, what it launches, and
 * the turn-boundary and runtime-turn signals that wake it.
 *
 * @module services/session/message-dispatcher/pump
 */
import { getMessageQueueStore, setQueuedWaitingOn } from '../message-queue-store.js';
import { emitQueueUpdate } from '../queue-stream-events.js';
import { primaryOf, projectorFor, queueKeyOf } from '../resolution/session-key-registry.js';
import { runtimeLockHolder } from '../session-lock.js';
import { logger } from '../../../lib/logger.js';
import {
  inFlight,
  launching,
  pending,
  pendingCompactions,
  releases,
  runtimeTurns,
  steering,
  withDispatchMutex,
} from './state.js';
import { launchDueCompaction } from './agent-compaction.js';
import { toRuns } from './run-feed.js';
import { launchGateHolds, setLaunchGateWake } from '../turn-port/launch-gate.js';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { PendingDispatch } from './types.js';

/**
 * Give a session's queue a chance to move, on the next microtask.
 *
 * Deferred rather than immediate because the two things that call it — the
 * projector's `turn_end` and a turn handing back its slot — both run inside
 * machinery the pump would otherwise re-enter.
 *
 * @param sessionId - The session whose queue should be reconsidered
 */
export function schedulePump(sessionId: string): void {
  const sessionKey = primaryOf(sessionId);
  queueMicrotask(() => {
    void withDispatchMutex(sessionKey, () => pumpLocked(sessionKey)).catch((err: unknown) => {
      logger.warn('[MessageDispatcher] pump failed', {
        sessionId: sessionKey,
        error: err instanceof Error ? err.message : String(err),
      });
    });
  });
}

// A chat the launch gate held is woken through its pump (spec §7.5).
setLaunchGateWake(schedulePump);

/**
 * Keep a waiting row from launching while a person sends it into the running
 * turn (Send now, DOR-3060). It keeps its place and its pending entry.
 *
 * @param messageId - The queue row.
 * @returns False when the row is already launching or already being sent now.
 */
export function holdForSteer(messageId: string): boolean {
  if (launching.has(messageId) || steering.has(messageId)) return false;
  steering.add(messageId);
  return true;
}

/**
 * Let a row held by {@link holdForSteer} launch again, and give its queue a
 * chance to move: a steer that did not land leaves it to run as its own turn.
 *
 * @param sessionId - The session whose queue holds the row.
 * @param messageId - The queue row.
 */
export function releaseSteerHold(sessionId: string, messageId: string): void {
  if (steering.delete(messageId)) schedulePump(sessionId);
}

/**
 * A row held by {@link holdForSteer} went into the running turn: take it off
 * the queue quietly. Not a removal: no `dropped` is reported, and its caller
 * is settled as answered, the way a drain join settles a folded row.
 *
 * @param sessionId - The session whose queue held the row.
 * @param messageId - The queue row.
 */
export function finishSteer(sessionId: string, messageId: string): void {
  const entry = pending.get(messageId);
  if (entry) clearTimeout(entry.timer);
  pending.delete(messageId);
  setQueuedWaitingOn(messageId, undefined);
  // Its words joined the running turn: its run is `superseded` with the row
  // (transition 6), never cancelled.
  const store = getMessageQueueStore();
  const removed = store?.atomically(() => {
    toRuns('send now', (feed) => feed.supersedeRow(messageId), undefined);
    return store.remove(messageId);
  });
  if (removed) emitQueueUpdate(sessionId);
  entry?.folded();
  steering.delete(messageId);
  schedulePump(sessionId);
}

/**
 * Launch the head of a session's queue, if anything may run.
 *
 * Order is the store's: by `position`, so the queue dispatches in the order a
 * person put it in, and a reorder is honoured without this needing to know a
 * reorder happened. Two gates stand in front of it, and both are refusals to
 * act rather than reasons to drop anything — whatever is queued stays queued.
 *
 * Must be called with the dispatch mutex held.
 */
export function pumpLocked(sessionKey: string): void {
  // Firing into an open approval, question or elicitation is the failure this
  // gate exists for: the agent is parked on a person, and a queued prompt
  // arriving now is answered by nobody and read as the person's reply by the
  // model. Reuse the probe the write-lock and the stall watchdog already share.
  if (projectorFor(sessionKey)?.hasPendingInteractions()) return;
  // One turn at a time on a session, whoever owns it. The pump is called both
  // when a turn ENDS on the projector and when one hands its slot back, and the
  // first of those fires while the ending turn still holds the write-lock — so
  // this gate is also what keeps the queue from racing a release it would lose.
  if (inFlight.has(sessionKey)) return;
  // Turns the agent started are still open: the slot is theirs, even when a
  // person's turn held it as they opened and has only now let it go (DOR-2829).
  if ((runtimeTurns.get(sessionKey)?.open ?? 0) > 0) {
    claimForRuntimeTurns(sessionKey);
    return;
  }
  // A summary the agent asked for runs first, once the turn that asked for it
  // has ended (DOR-2732; the module doc says why it goes ahead of the queue).
  if (launchDueCompaction(sessionKey)) return;
  const next = nextToLaunch(sessionKey);
  // Nothing here to launch and the chat is free: a protected start waiting `chat_busy` on the
  // space side is handed over again now, at this state's own wake (T11b, §4.7).
  if (!next) toRuns('chat free', (feed) => feed.chatMayBeFree?.(sessionKey), undefined);
  // A delivery the runtime already owes is on its way, and it opens a segment of
  // its own (spec `warm-process-lifecycle` D6). Launching now would put the
  // person's words and a background helper's report into one turn. The runtime
  // owes this gate a bound — it is re-asked at the next boundary, and the
  // runtime's own clock releases it — so a queue held here always moves again.
  if (!next || next.runtime.isSegmentPending?.(sessionKey) === true) return;
  next.launch({ budgetExhausted: false });
}

/**
 * What the pump launches next, if anything may launch: the head row, else the
 * oldest entry without a row (spec `turns-survive-restarts` §7.5). Rows go in
 * the queue's order, which a person can change, and entries without a row in
 * the order they arrived; a row never waits behind an entry without one, nor
 * one without a row behind a row the pump cannot launch.
 *
 * A row the pump cannot launch: one deferred (`notBefore`), held for the
 * agent's background work (it, and every row behind it, waits: order is never
 * changed behind a person's back, and a boundary or the runtime's release tries
 * it again), or refused by the write-lock. And every entry asks the launch
 * gate (§7.5): while the chat has a run a restart ended that is not decided,
 * or a continuation still to make or start, only that continuation goes.
 */
function nextToLaunch(sessionKey: string): PendingDispatch | undefined {
  const now = Date.now();
  const waiting = orderedWaiting(sessionKey).filter(
    // Budget-held documents occupy no runtime slot and cannot block a person's work.
    (entry) => entry.notBefore === undefined || entry.notBefore <= now
  );
  const rows = new Set(
    (getMessageQueueStore()?.list(queueKeyOf(sessionKey)) ?? []).map((r) => r.id)
  );
  const head = waiting.find((entry) => rows.has(entry.messageId));
  const rowless = waiting.find((entry) => !rows.has(entry.messageId));
  for (const entry of [head, rowless]) {
    if (!entry || entry.waitingOnLock || entry.held !== undefined) continue;
    if (launchGateHolds(sessionKey, entry.runId)) continue;
    return entry;
  }
  return undefined;
}

/**
 * A turn the AGENT started has opened on this session, so nothing queued may
 * launch into it (spec `warm-process-lifecycle` D6).
 *
 * Claimed at the turn's WINDOW OPEN rather than when it takes the session's
 * write-lock, and the gap is the reason this exists: the lock may be a moment
 * from free, and a queued message launched into that moment lands in the middle
 * of a turn the agent is already running.
 *
 * A dispatched turn already holding the slot keeps it. That is not a conflict to
 * resolve here — the runtime turn will wait for the write-lock like any other
 * holder — and overwriting the claim would tell this module the person's turn
 * had ended.
 *
 * Every turn the agent starts is COUNTED, whoever holds the slot (DOR-2829).
 * Several helpers finishing at once open several of them within milliseconds —
 * the CLI gives each report a segment, and all but the last end empty — and
 * only the first took the slot, so its end handed the session back while the
 * agent was still writing its answer. A message launched then took the
 * write-lock ahead of that answer's projection, and the turn it opened settled
 * the answer as a failure. While any are open, the slot is theirs whenever it
 * comes free: here, at a close that is not the last, and in {@link pumpLocked}.
 *
 * @param sessionId - The session the agent started talking on, in any id it
 *   answers to
 */
export function noteRuntimeTurnOpen(sessionId: string): void {
  const sessionKey = primaryOf(sessionId);
  const turns = runtimeTurns.get(sessionKey) ?? { open: 0 };
  turns.open += 1;
  runtimeTurns.set(sessionKey, turns);
  claimForRuntimeTurns(sessionKey);
}

/**
 * Take the slot for the agent's open turns, if nothing holds it.
 *
 * @param sessionKey - The resolved session id
 */
function claimForRuntimeTurns(sessionKey: string): void {
  const turns = runtimeTurns.get(sessionKey);
  if (turns === undefined || inFlight.has(sessionKey)) return;
  const token = Symbol('dispatcher-runtime-turn');
  turns.token = token;
  inFlight.set(sessionKey, {
    clientId: runtimeLockHolder(sessionKey),
    token,
    startedAt: Date.now(),
    // A runtime turn reports no `turn_start` to this module, so nothing could
    // ever flip this. False is the conservative answer and the deliberate one: a
    // slot that never claims to have started reads as still producing for as
    // long as it is held.
    sawTurnStart: false,
  });
}

/**
 * That turn has ended: once it was the last one open, give the session back and
 * let the queue move.
 *
 * Only clears a slot this module's own runtime-turn claim owns — a dispatched
 * turn that was already running when the agent started talking holds the slot
 * on its own token, and a runtime turn ending must not hand away a person's
 * turn. While others are still open the claim stays, and is taken if that
 * person's turn has since let the slot go.
 *
 * At the last one, the runtime is asked whether it still has a turn open. An
 * agent-started one should not be: each is announced here as it opens. The
 * open turn may also be one a caller started without the queue (a forced
 * launch, a direct delivery), so the `warn` names no owner, and the count is
 * reset all the same, so a miscount can never hold the queue for good.
 *
 * @param sessionId - The session whose agent-initiated turn ended
 * @param runtime - The runtime the turn ran on, asked at the last close
 */
export function noteRuntimeTurnClosed(
  sessionId: string,
  runtime?: Pick<AgentRuntime, 'isTurnOpen'>
): void {
  const sessionKey = primaryOf(sessionId);
  const turns = runtimeTurns.get(sessionKey);
  if (turns !== undefined && turns.open > 1) {
    turns.open -= 1;
    claimForRuntimeTurns(sessionKey);
  } else {
    if (turns !== undefined && runtime?.isTurnOpen?.(sessionId) === true) {
      logger.warn(
        '[MessageDispatcher] the last agent-started turn ended while a turn is still open on the runtime',
        { sessionId: sessionKey, resetTo: 0 }
      );
    }
    runtimeTurns.delete(sessionKey);
    if (turns?.token !== undefined && inFlight.get(sessionKey)?.token === turns.token) {
      inFlight.delete(sessionKey);
    }
  }
  // A turn ending is a turn boundary, whoever ran it: it re-arms every message
  // the write-lock refused and gives the queue its chance to move.
  noteTurnBoundary(sessionKey);
}

/**
 * Let every message (and any summary the agent asked for) the write-lock
 * refused on this session try again, because the lock has just been let go. The pump runs them; this only clears the mark
 * that makes it step over them.
 *
 * @param sessionKey - The resolved session id
 */
export function rearmLockWaiters(sessionKey: string): void {
  for (const entry of pending.values()) {
    if (entry.sessionKey === sessionKey) entry.waitingOnLock = false;
  }
  const compaction = pendingCompactions.get(sessionKey);
  if (compaction) compaction.waitingOnLock = false;
}

/**
 * Is a message on this session held for the agent's background work (DOR-2065)?
 *
 * @param sessionKey - The resolved session id
 */
export function hasHeldMessage(sessionKey: string): boolean {
  for (const entry of pending.values()) {
    if (entry.sessionKey === sessionKey && entry.held !== undefined) return true;
  }
  return false;
}

/**
 * A session's waiting dispatches in the order they should run.
 *
 * The stored `position` is the authority, because that is what a reorder edits
 * and what every window reads. A dispatch with no row behind it — no store is
 * wired, as in most unit tests — keeps its arrival
 * order, which is the same answer for a queue nobody can reorder. `sort` is
 * stable, so the two groups interleave predictably rather than by accident.
 */
export function orderedWaiting(sessionKey: string): PendingDispatch[] {
  const rows = getMessageQueueStore()?.list(queueKeyOf(sessionKey)) ?? [];
  const rank = new Map(rows.map((row, index) => [row.id, index]));
  return [...pending.values()]
    .filter((entry) => entry.sessionKey === sessionKey)
    .sort(
      (a, b) =>
        (rank.get(a.messageId) ?? Number.MAX_SAFE_INTEGER) -
        (rank.get(b.messageId) ?? Number.MAX_SAFE_INTEGER)
    );
}

/**
 * The dispatcher's signal that a turn boundary was reached — wired to the
 * projector at the composition root.
 *
 * Fired for `turn_end` and for `interaction_resolved`, and for nothing else.
 * That list is the whole contract: a turn that ENDED is the only thing that
 * frees the session for the message behind it, and an interaction that was
 * ANSWERED is the only thing that clears the other gate. A bare `result` is
 * deliberately not on it.
 *
 * @param sessionId - The session whose boundary was reached
 */
export function noteTurnBoundary(sessionId: string): void {
  // A boundary is the only thing that can change the write-lock's answer, so it
  // is also what re-arms a message the lock refused earlier.
  const sessionKey = primaryOf(sessionId);
  releases.set(sessionKey, (releases.get(sessionKey) ?? 0) + 1);
  for (const entry of pending.values()) {
    if (entry.sessionKey !== sessionKey) continue;
    entry.waitingOnLock = false;
    // Try a held message again: the work may be done. If it is not, the
    // runtime holds it again, and the queue shows the latest counts.
    entry.held = undefined;
  }
  const compaction = pendingCompactions.get(sessionKey);
  if (compaction) compaction.waitingOnLock = false;
  schedulePump(sessionId);
}
