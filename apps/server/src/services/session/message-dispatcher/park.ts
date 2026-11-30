/**
 * Parking accepted messages until the pump releases them: putting a message
 * whose launch started no turn back in line (or giving up on it), holding one
 * for the agent's background work, and the bounded wait every parked message
 * runs under.
 *
 * @module services/session/message-dispatcher/park
 */
import type { QueuedWaitingOn } from '@dorkos/shared/types';
import { getMessageQueueStore, setQueuedWaitingOn } from '../message-queue-store.js';
import type { TriggerTurnResult } from '../trigger-turn.js';
import { emitQueueUpdate } from '../queue-stream-events.js';
import { logger } from '../../../lib/logger.js';
import { captureDispatchScope } from '../../../lib/dispatch-context.js';
import {
  getPrivateSessionMessageAcceptanceService,
  PrivateSessionMessageRefusalError,
} from '../private-messages/acceptance.js';
import { emitLifecycle, inFlight, pending, steering, sweptWhileLaunching } from './state.js';
import { launchDispatch } from './launch.js';
import { schedulePump } from './pump.js';
import { projectorFor } from '../resolution/session-key-registry.js';
import { SESSIONS } from '../../../config/constants.js';
import { feedRun, handBackRun } from './run-feed.js';
import type { DispatchPlan, PendingDispatch } from './types.js';

/**
 * Cancel a message's run: it will not run (transition 5 from `queued`, 9 from
 * `starting`).
 *
 * @param plan - The message.
 * @param why - What ended it, kept on the run.
 */
function cancelRun(plan: DispatchPlan, why: string): void {
  feedRun(plan, 'cancel', (feed, runId) => feed.cancel(runId, why));
}

/**
 * A launch whose run was asked to stop before its runtime was called: the run
 * ends `stopped` (transition 9), nothing ran, and its caller hears so (DOR-5562).
 *
 * @param plan - The message.
 */
export function endStoppedLaunch(plan: DispatchPlan): void {
  pending.delete(plan.messageId);
  cancelRun(plan, 'stopped');
  plan.turn.onSettled?.('failed');
}

/**
 * Whether the session is parked on a person's answer (an approval, a question,
 * a sign-in the runtime reports as an interaction).
 *
 * @param sessionKey - The session.
 */
function stillWaitingOnPerson(sessionKey: string): boolean {
  return projectorFor(sessionKey)?.hasPendingInteractions() === true;
}

/**
 * Whether a waiting trigger should keep waiting rather than give up (DOR-3113).
 *
 * Only while a live turn holds the session: an answer stranded by an
 * interrupted stream has nobody to resume it, and a trigger must not wait
 * hours behind it. Then while that turn is parked on a person, and once it
 * has been, for as long as the same turn runs on after the answer. Never
 * longer than an answer itself may take, and never for a transient trigger,
 * which has no later moment worth running at (DOR-1239).
 *
 * @param plan - The waiting message.
 */
function waitsOnPerson(plan: DispatchPlan): boolean {
  if (plan.transient || !inFlight.has(plan.sessionKey)) return false;
  if (plan.personWaitSince === undefined && !stillWaitingOnPerson(plan.sessionKey)) return false;
  const since = plan.personWaitSince ?? plan.startedWaitingAt;
  return Date.now() - since < SESSIONS.INTERACTION_PARK_CEILING_MS;
}

/**
 * Start a fresh wait budget for a trigger held behind a person's answer, so the
 * answer arriving late in a wait does not leave it nothing to wait with.
 *
 * @param plan - The waiting message.
 */
function keepWaitingOnPerson(plan: DispatchPlan): void {
  plan.personWaitSince ??= plan.startedWaitingAt;
  plan.startedWaitingAt = Date.now();
}

/**
 * Give up on a message whose launch started no turn, or put it back in line.
 *
 * Which of the two is the caller's `whenBusy`, and the difference is a promise
 * to a person: a message somebody typed and was told was accepted must survive
 * a launch the write-lock refused, while a machine-generated trigger that asked
 * not to wait must not be left sitting in their composer.
 *
 * **{@link DispatchPlan.answered} outranks `whenBusy`**, because by then the
 * refusal the caller asked for is no longer available: it is holding an
 * `accepted: true` and there is no channel to take that back. Dropping the
 * message would leave it waiting for a turn nothing will ever start — for a room
 * that is a claim held to its ceiling and a "something went wrong" an hour
 * later, over a message the model never saw. It goes back in line instead, which
 * is what the acceptance promised.
 *
 * **A refusing plan's second chance is bounded by its ORIGINAL budget**, and the
 * bound is what keeps "goes back in line" from meaning "forever". Every
 * re-park used to arm a fresh {@link DispatchPlan.budgetMs} timer while
 * `startedWaitingAt` was never reset, so a stranger who kept the session simply
 * kept the cycle going: refused, re-parked, refused again, once per
 * `SESSIONS.LOCK_TTL_MS` for as long as the process lived. What is re-parked
 * here is therefore what is LEFT of the wait the caller was accepted under —
 * computed from the original `startedWaitingAt`, never restarted — and when
 * nothing is left the plan is dropped, once, with a warning. A trigger whose
 * whole point was not to run late has no business running an hour late on its
 * fourth attempt.
 *
 * Dropping is safe HERE in a way it is not at acceptance, because the drop is
 * terminal and reported: {@link DispatchMessageOpts.onSettled} fires `'failed'`,
 * which is the caller's cue to take whatever its own "could not answer" path is
 * (for a room, the wait its collector is already holding). What the acceptance
 * promised was an answer or an honest failure, and this is the second.
 *
 * A message already gone from the queue — removed from another window between
 * the launch and its refusal — is left gone.
 */
export function returnToQueue(plan: DispatchPlan): void {
  // **Checked FIRST** (DOR-1239). A transient plan has no later moment worth
  // running at, and it is `answered: true` by construction — so the bounded
  // second chance below would otherwise re-park it and, at the bound, force it
  // through with `budgetExhausted` into a stream that is still open.
  if (plan.transient) {
    dropTransient(plan, 'the launch could not start it');
    return;
  }
  // Its words are at their source: the space side hands it over again for a
  // new launch, rather than this process keeping a copy (§6.2).
  if (plan.wordsAtSource) {
    pending.delete(plan.messageId);
    handBackRun(plan);
    // The launch path's settle is the only release of the launch slot this
    // hand-over claimed (`countsTowardLaunchCap`); the next hand-over claims its own.
    plan.turn.onSettled?.('failed');
    return;
  }
  if (plan.whenBusy !== 'queue') {
    // No row was ever written for a refusing plan (see the module doc), so
    // giving up on one is simply declining to re-park it.
    if (!plan.answered) {
      cancelRun(plan, 'refused_busy');
      return;
    }
    const remainingMs = plan.budgetMs - (Date.now() - plan.startedWaitingAt);
    // Waiting on a person is not a turn gone dark (DOR-3113): the trigger
    // waits behind the approval, as long as the approval itself may wait,
    // instead of being dropped as a failure after five minutes.
    if (remainingMs <= 0 && waitsOnPerson(plan)) {
      keepWaitingOnPerson(plan);
      parkDispatch(plan, unwatchedSettle(plan), { waitingOnLock: true });
      return;
    }
    if (remainingMs <= 0) {
      logger.warn('[MessageDispatcher] a refusing trigger spent its whole wait and was dropped', {
        sessionId: plan.sessionKey,
        messageId: plan.messageId,
        budgetMs: plan.budgetMs,
        waitedMs: Date.now() - plan.startedWaitingAt,
      });
      // Reported here or nowhere: this plan's caller was answered
      // `accepted: true` at acceptance and has been waiting on the turn ever
      // since, and no turn will now start for it. The refusal names a wait on
      // a person for a caller that reads it.
      cancelRun(plan, 'wait_spent');
      plan.turn.onSettled?.(
        'failed',
        stillWaitingOnPerson(plan.sessionKey) ? 'pending-interaction' : undefined
      );
      return;
    }
    parkDispatch(plan, unwatchedSettle(plan), { waitingOnLock: true, budgetMs: remainingMs });
    return;
  }
  const store = getMessageQueueStore();
  if (store && !store.get(plan.messageId)) {
    // No row to put back (it was removed, or never written): no turn will
    // start for this message, so its caller hears that now, or never (a
    // launch-cap slot is released on it). Its run goes with it.
    cancelRun(plan, 'removed');
    emitLifecycle({
      phase: 'dropped',
      messageId: plan.messageId,
      reason: sweptWhileLaunching.delete(plan.messageId) ? 'session_gone' : 'removed',
    });
    plan.turn.onSettled?.('failed');
    return;
  }
  parkDispatch(plan, unwatchedSettle(plan), { waitingOnLock: true });
}

/**
 * Keep a queued message waiting on the agent's background work, showing every
 * window what it waits on (spec `warm-process-lifecycle` D2a, DOR-2065).
 *
 * It holds no lock and no turn while it waits, so the stall watchdog never sees
 * it and a helper's own wake-up still runs as the agent's own turn. It is tried
 * again at every turn boundary, at every gate release from the runtime (the
 * work ending, its process going, Switch now), and at `releaseAt`.
 *
 * @param plan - The message
 * @param waitingOn - What it waits on, as the runtime reported it
 */
export function holdInQueue(plan: DispatchPlan, waitingOn: QueuedWaitingOn): void {
  // Taken off the queue while this attempt was under way (a Remove or a Stop
  // finds nothing armed to cancel then): it is dropped, exactly as
  // {@link returnToQueue} drops a refused launch whose row is gone.
  const store = getMessageQueueStore();
  if (!plan.wordsAtSource && store && !store.get(plan.messageId)) {
    setQueuedWaitingOn(plan.messageId, undefined);
    cancelRun(plan, 'removed');
    emitLifecycle({
      phase: 'dropped',
      messageId: plan.messageId,
      reason: sweptWhileLaunching.delete(plan.messageId) ? 'session_gone' : 'removed',
    });
    plan.turn.onSettled?.('failed');
    return;
  }
  if (!plan.wordsAtSource && setQueuedWaitingOn(plan.messageId, waitingOn)) {
    emitQueueUpdate(plan.sessionKey);
  }
  parkDispatch(plan, unwatchedSettle(plan), { held: waitingOn });
}

/**
 * Give up on a {@link DispatchPlan.transient} message, and say so.
 *
 * The whole disposal: there is no row to remove and nobody holding a request
 * open, so the log line is the only trace it leaves. It is a `warn` because a
 * trigger somebody's click generated did not reach the model, even though the
 * caller was told it was accepted — rare (it needs a stream that stays open past
 * the wait bound, or a stranger taking the session in the same beat), and
 * invisible without this.
 *
 * @param plan - The transient plan being dropped
 * @param why - What stopped it, for the log line
 */
export function dropTransient(plan: DispatchPlan, why: string): void {
  pending.delete(plan.messageId);
  // No row to delete, but its run is cancelled all the same (§4.7).
  cancelRun(plan, 'transient');
  logger.warn('[MessageDispatcher] a refusing caller’s trigger was dropped rather than run late', {
    sessionId: plan.sessionKey,
    messageId: plan.messageId,
    clientId: plan.clientId,
    why,
  });
}

/**
 * Put a launch back in the pending set because another run of its chat is
 * `started` or `running` (spec `turns-survive-restarts` §4.7, §5: one writer
 * per chat). That run's settle hands the slot back and runs the pump, which
 * tries this one again; its turn is bounded by the stall guard, so the wait
 * is too.
 *
 * - A queued message re-parks with what is left of its bound. One whose bound
 *   is spent (the wait-bound launch) re-parks with no timer at all: forcing it
 *   through would make it a second writer behind a quiet turn whose lock ran
 *   out, which is exactly what this rule removes.
 * - A refusing caller nobody has answered yet is refused, as a busy chat
 *   refuses it today, and its run cancelled. An answered one keeps today's
 *   bound: re-parked with what is left, dropped once it is spent (unless the
 *   turn ahead is waiting on a person, DOR-3113).
 * - A transient trigger is dropped: it has no later moment worth running at.
 *
 * A run another boot left live is the exception to "its settle wakes it":
 * nothing in this process will settle it, and the record retires it once its
 * lease runs out. So the launch is parked not before `retryAt`, and the pump
 * tries it again at that moment, whatever is left of its bound (a no-timer
 * re-park included), rather than wait out a whole bound behind a turn that
 * is already gone.
 *
 * Known edge: a re-parked message can be passed by a later one of its chat
 * that launches first (a direct launch the slot did not stop); the record
 * still keeps one writer, only their order can change until T15's gate holds
 * every path.
 *
 * @param plan - The launch that met a live run.
 * @param budgetExhausted - Whether the wait bound launched it.
 * @param retryAt - Epoch ms at which the live run, another boot's, can be retired.
 */
export function reparkBehindLiveRun(
  plan: DispatchPlan,
  budgetExhausted: boolean,
  retryAt?: number
): void {
  if (plan.transient) {
    dropTransient(plan, 'another turn of its chat was running');
    return;
  }
  const remainingMs = budgetExhausted ? 0 : plan.budgetMs - (Date.now() - plan.startedWaitingAt);
  if (plan.whenBusy !== 'queue') {
    if (!plan.answered) {
      cancelRun(plan, 'refused_busy');
      return;
    }
    if (remainingMs <= 0 && waitsOnPerson(plan)) {
      keepWaitingOnPerson(plan);
      parkDispatch(plan, unwatchedSettle(plan));
      return;
    }
    if (remainingMs <= 0) {
      cancelRun(plan, 'wait_spent');
      plan.turn.onSettled?.(
        'failed',
        stillWaitingOnPerson(plan.sessionKey) ? 'pending-interaction' : undefined
      );
      return;
    }
  }
  parkDispatch(plan, unwatchedSettle(plan), {
    ...(remainingMs > 0 ? { budgetMs: remainingMs } : { noTimer: true as const }),
    ...(retryAt !== undefined ? { notBefore: new Date(retryAt).toISOString() } : {}),
  });
}

/**
 * Settlement handlers for a launch nobody is waiting on.
 *
 * Every parked dispatch is one of these now: the caller was answered at
 * ACCEPTANCE (task 2.4), and an adopted row's caller belonged to a process that
 * is gone. So a failure has to be reported here or it is reported nowhere.
 */
export function unwatchedSettle(plan: DispatchPlan): {
  resolve(result: TriggerTurnResult): void;
  reject(err: unknown): void;
} {
  return {
    resolve: () => {},
    reject: (err: unknown) => {
      logger.warn('[MessageDispatcher] a waiting message failed to start', {
        sessionId: plan.sessionKey,
        messageId: plan.messageId,
        error: err instanceof Error ? err.message : String(err),
      });
    },
  };
}

/**
 * Park a message in the pending set until the pump releases it, bounded so a
 * turn that went dark cannot make it wait forever.
 *
 * @param plan - The message and everything its turn will need
 * @param settle - Receives the launch's result, however it settles
 * @param opts.waitingOnLock - This message has already been refused by the
 *   write-lock once, so the pump leaves it alone until a turn boundary; see
 *   {@link PendingDispatch.waitingOnLock}
 * @param opts.budgetMs - How long THIS park may last, when that is less than the
 *   plan's whole budget. A re-park passes what is left of the original wait
 *   rather than the whole of it again; see {@link returnToQueue}.
 * @param opts.noTimer - No wait bound at all: only the pump starts it, at the
 *   settle of the run it waits behind ({@link reparkBehindLiveRun}).
 */
export function parkDispatch(
  plan: DispatchPlan,
  settle: { resolve(result: TriggerTurnResult): void; reject(err: unknown): void },
  opts?: {
    waitingOnLock?: boolean;
    budgetMs?: number;
    notBefore?: string;
    schedulingRetry?: boolean;
    held?: QueuedWaitingOn;
    noTimer?: true;
  }
): void {
  if (plan.turn.privateDispatchSignal?.aborted) {
    settle.resolve({ accepted: false, suspended: true });
    return;
  }
  // Taken HERE, where the message was accepted, and applied wherever the pump
  // eventually calls `launch` — which is inside the PREVIOUS turn's scope on
  // both routes that reach it: the projector's `turn_end`, and the turn handing
  // its slot back. Correlation follows the call chain, and a parked closure's
  // call chain is not its own, so without this snapshot a queued turn logs
  // under the id of the turn it waited behind (DOR-1159). The `setTimeout`
  // below never had the problem, because a timer captures its creation context;
  // this makes the two paths agree.
  const scope = captureDispatchScope();
  const deadline = (): number | undefined => {
    const receiptId = plan.turn.privateReceiptId;
    const durable = receiptId
      ? getPrivateSessionMessageAcceptanceService()?.dispatchNotBefore(receiptId)
      : undefined;
    const dates = [durable, opts?.notBefore].filter((date) => date !== undefined);
    if (dates.some((date) => !Number.isFinite(Date.parse(date))))
      throw new PrivateSessionMessageRefusalError(
        'invalid_source_deferral',
        'This private message cannot be scheduled.'
      );
    return dates.length ? Math.max(...dates.map((date) => Date.parse(date))) : undefined;
  };
  // A failed schedule read proves no authority loss. Retry its real gate after a bounded
  // delay, without changing the source's durable budget deadline or claiming a runtime slot.
  const schedulingRetryMs = 1000;
  const notBefore = opts?.schedulingRetry ? Date.now() + schedulingRetryMs : deadline();
  const rearmDeadline = (): void => {
    clearTimeout(entry.timer);
    entry.timer = setTimeout(
      () => {
        // The timer only wakes the ordinary pump; it never bypasses a busy runtime.
        if (pending.get(plan.messageId) !== entry) return;
        if (entry.notBefore !== undefined && entry.notBefore > Date.now()) rearmDeadline();
        else schedulePump(entry.sessionKey);
      },
      Math.min(2_147_483_647, Math.max(1, (entry.notBefore ?? Date.now()) - Date.now()))
    );
    entry.timer.unref?.();
  };
  const entry: PendingDispatch = {
    abandon: () => plan.turn.onSettled?.('failed'),
    folded: () => plan.turn.onSettled?.('ok'),
    ...(plan.turn.privateDispatchSignal
      ? { privateDispatchSignal: plan.turn.privateDispatchSignal }
      : {}),
    messageId: plan.messageId,
    ...(plan.runId !== undefined ? { runId: plan.runId } : {}),
    sessionKey: plan.sessionKey,
    clientId: plan.clientId,
    runtime: plan.runtime,
    waitingOnLock: opts?.waitingOnLock ?? false,
    ...(notBefore !== undefined ? { notBefore } : {}),
    ...(opts?.held !== undefined ? { held: opts.held } : {}),
    launch: (launchOpts) => {
      if (pending.get(plan.messageId) !== entry) return;
      // A person is sending it into the running turn (Send now): the steer's
      // end runs the pump again if it did not land (DOR-3060). A forced start
      // (its wait ran out) is tried again shortly, so it is never lost.
      if (steering.has(plan.messageId)) {
        if (launchOpts.budgetExhausted) {
          clearTimeout(entry.timer);
          entry.timer = setTimeout(() => entry.launch(launchOpts), 1_000);
          entry.timer.unref?.();
        }
        return;
      }
      if (plan.turn.privateDispatchSignal?.aborted) {
        clearTimeout(entry.timer);
        pending.delete(plan.messageId);
        settle.resolve({ accepted: false, suspended: true });
        return;
      }
      // Recheck durable authority even when the ordinary wait-budget timer forces a launch.
      try {
        entry.notBefore = deadline();
      } catch (error) {
        const receiptId = plan.turn.privateReceiptId;
        const service = getPrivateSessionMessageAcceptanceService();
        if (receiptId && !service?.isPreclaimRefusal(receiptId, error)) {
          entry.notBefore = Date.now() + schedulingRetryMs;
          rearmDeadline();
          return;
        }
        clearTimeout(entry.timer);
        pending.delete(plan.messageId);
        if (receiptId && service) {
          service.cancel(
            receiptId,
            error instanceof PrivateSessionMessageRefusalError
              ? error.code
              : 'authority_changed_before_dispatch'
          );
          emitQueueUpdate(entry.sessionKey);
        }
        settle.reject(error);
        schedulePump(entry.sessionKey);
        return;
      }
      if (entry.notBefore !== undefined && entry.notBefore > Date.now()) {
        rearmDeadline();
        schedulePump(entry.sessionKey);
        return;
      }
      if (!pending.delete(plan.messageId)) return;
      clearTimeout(entry.timer);
      scope(() => {
        void launchDispatch(plan, launchOpts).then(settle.resolve, settle.reject);
      });
    },
    // Bounded for the same reason DOR-1088 bounds its chain: the write-lock has
    // a TTL and a queue does not, so a turn that went dark would otherwise hand
    // the session to a stranger while its own client's message waited forever.
    //
    // The bound ends two different ways, because the two kinds of waiting made
    // two different promises. A queued message is somebody's words: it launches
    // anyway, meeting the write-lock as a stranger would. A transient one is a
    // refusing caller's trigger: forcing it through would put a second
    // `sendMessage` on a session whose stream is still open, so it is dropped.
    //
    // How LONG the bound is, is the other half: a re-park spends what is left of
    // the original wait rather than a fresh copy of it (DOR-1242).
    //
    // A message held for background work is the exception (DOR-2065): it
    // already waited past nothing, and launching it at the bound would restart
    // the agent under the work it is waiting on. Its bound is the runtime's own
    // ceiling, `releaseAt`, where it is tried again like at any boundary.
    timer: opts?.noTimer
      ? undefined
      : setTimeout(
          () => onBudgetSpent(),
          opts?.held !== undefined
            ? Math.min(2_147_483_647, Math.max(1, opts.held.releaseAt - Date.now() + 1))
            : (opts?.budgetMs ?? plan.budgetMs)
        ),
  };
  /** What the wait bound does when it is reached; see the comment on `timer`. */
  function onBudgetSpent(): void {
    if (opts?.held !== undefined) {
      if (pending.get(plan.messageId) !== entry) return;
      entry.held = undefined;
      schedulePump(entry.sessionKey);
      return;
    }
    // Words at their source are never forced at the bound: it wakes the pump
    // and waits again, and the run's own deadline is the space side's (§4.7).
    if (plan.wordsAtSource) {
      if (pending.get(plan.messageId) !== entry) return;
      entry.timer = setTimeout(onBudgetSpent, plan.budgetMs);
      entry.timer.unref?.();
      schedulePump(entry.sessionKey);
      return;
    }
    // Still behind a person's answer: wait a fresh budget on this same entry,
    // rather than force a launch the parked turn's lock would refuse (DOR-3113).
    if (waitsOnPerson(plan)) {
      if (pending.get(plan.messageId) !== entry) return;
      keepWaitingOnPerson(plan);
      entry.timer = setTimeout(onBudgetSpent, plan.budgetMs);
      entry.timer.unref?.();
      return;
    }
    if (plan.transient) {
      dropTransient(plan, 'the stream it was waiting on had not closed within the wait budget');
      return;
    }
    entry.launch({ budgetExhausted: true });
  }
  entry.timer?.unref?.();
  pending.set(plan.messageId, entry);
  if (notBefore !== undefined && notBefore > Date.now()) rearmDeadline();
}
