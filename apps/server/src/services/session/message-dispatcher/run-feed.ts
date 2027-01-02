/**
 * The dispatcher's hook into the run record (spec `turns-survive-restarts`
 * §4.7, DOR-5159): each dispatcher moment that changes what became of a turn
 * is written, through the facts sink, in the same synchronous step as the
 * in-memory decision it records.
 *
 * The record never decides for the dispatcher but in one place: a launch that
 * finds another run of its chat `started` or `running` does not go on
 * ({@link launchVerdictOf}). Everything else is a record of what the
 * dispatcher's own rules already did. A failure to write is logged and never
 * breaks the turn it describes (a start aside: {@link reportStart}), but the record is then behind: a run may be
 * left live with nothing in this process running it. That is why a run is
 * held (`holdRun` in `turn-port/facts.ts`) only while its launch or turn is
 * under way here: a live run of this boot nobody holds is retired at the next
 * read of its chat, so one failed write cannot hold the chat's next launch.
 *
 * With no run record wired, every call here is skipped and every launch goes
 * on, exactly as before the record existed.
 *
 * @module services/session/message-dispatcher/run-feed
 */
import type { RunFact } from '@dorkos/shared/turn-port';
import { logger } from '../../../lib/logger.js';
import { queueKeyOf } from '../resolution/session-key-registry.js';
import { peekProjector, type TurnBoundaryKind } from '../session-state-projector.js';
import {
  turnFacts,
  type AdoptedRun,
  type DispatcherRunFeed,
  type LaunchVerdict,
  type ObservedTurnEnd,
} from '../turn-port/facts.js';
import { launchGateHolds } from '../turn-port/launch-gate.js';
import type { DispatchPlan } from './types.js';

/**
 * Write one moment to the record, logging rather than throwing.
 *
 * @param what - The moment, for the log line.
 * @param write - The write.
 * @param fallback - What to answer when nothing is wired or the write fails.
 */
export function toRuns<T>(what: string, write: (feed: DispatcherRunFeed) => T, fallback: T): T {
  const feed = turnFacts()?.dispatcher;
  if (!feed) return fallback;
  try {
    return write(feed);
  } catch (err) {
    logger.error('[MessageDispatcher] the run record refused a write', {
      what,
      error: err instanceof Error ? err.message : String(err),
    });
    return fallback;
  }
}

/**
 * Report one of the port's facts about a run.
 *
 * @param fact - What happened.
 */
export function reportRun(fact: RunFact): void {
  const sink = turnFacts();
  if (!sink) return;
  try {
    sink.report(fact);
  } catch (err) {
    logger.error('[MessageDispatcher] the run record refused a fact', {
      kind: fact.kind,
      runId: 'runId' in fact ? fact.runId : undefined,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * Report that a caller's turn started, before its words go to the runtime.
 * The one fact whose write must succeed: a turn whose start is not saved does
 * not run (spec `space-computer-contract` §5.2, D20).
 *
 * @param fact - The run's `started` fact.
 * @throws When the record refused the write.
 */
export function reportStart(fact: Extract<RunFact, { kind: 'started' }>): void {
  turnFacts()?.report(fact);
}

/**
 * A run whose start could not be saved never ran, so it is cancelled.
 *
 * @param runId - The run.
 */
export function startNotSaved(runId: string): void {
  toRuns('start not saved', (feed) => feed.cancel(runId, 'start_not_saved'), undefined);
}

/**
 * The run for a message the dispatcher just accepted (transition 1): called
 * inside the transaction that writes its queue row, when it has one.
 *
 * @param plan - What the message carries: its chat and its origin.
 * @param queueMessageId - Its queue row, when it has one.
 * @param startKey - The key its source made it under, when it has one.
 * @throws When a keyed turn's run can't be recorded: its key may be another
 *   try's, whose turn ran or is running, so this one must not run beside it.
 */
export function acceptRun(
  plan: Pick<DispatchPlan, 'sessionId'> & { turn: Pick<DispatchPlan['turn'], 'origin'> },
  queueMessageId: string | undefined,
  startKey?: string
): string | undefined {
  const runId = toRuns(
    'accept',
    (feed) =>
      feed.accept({
        chatKey: queueKeyOf(plan.sessionId),
        origin: plan.turn.origin ?? null,
        ...(queueMessageId !== undefined ? { queueMessageId } : {}),
        ...(startKey !== undefined ? { startKey } : {}),
      }),
    undefined
  );
  if (runId === undefined && startKey !== undefined && turnFacts()?.dispatcher)
    throw new Error('A turn with a key needs its own run, and none could be saved.');
  // A turn with no run tells nobody it finished (C13): only the run record owes that notice.
  // DOR-5623 carries keeping it for a turn whose run the record refused.
  if (runId === undefined && turnFacts()?.dispatcher) {
    logger.warn(
      '[MessageDispatcher] a turn will run with no run record; nobody will be told it finished',
      {
        sessionId: plan.sessionId,
      }
    );
  }
  return runId;
}

/**
 * A run the turn port saved took its words into the queue: the row is
 * recorded on it, inside the transaction that writes the row (§4.7, write 1).
 *
 * @param runId - The run the port saved.
 * @param queueMessageId - Its queue row.
 * @returns False when the run was taken back meanwhile: the row must not stay.
 */
export function recordRunRow(runId: string, queueMessageId: string): boolean {
  return toRuns('row taken', (feed) => feed.queueRowTaken(runId, queueMessageId), true);
}

/**
 * The synchronous last check before a rowless runtime send (DOR-5562).
 * An owned extension must also win the destination's first-send decision.
 */
export function checkRunSend(plan: DispatchPlan, rowless: boolean) {
  const {
    runId,
    turn: { claimExtensionSend },
  } = plan;
  if (claimExtensionSend && (!rowless || !plan.wordsAtSource || plan.messageId !== runId))
    return { stopAsked: () => true };
  if (runId === undefined || !rowless) return {};
  const stopAsked = () => toRuns('stop asked', (feed) => feed.stopAsked(runId), false);
  if (!claimExtensionSend) return { stopAsked };
  let release: ReturnType<typeof claimExtensionSend> = false;
  return {
    stopAsked: () => {
      // Asked again once the runtime waits to send: a claim already won is sent.
      if (release) return false;
      if (stopAsked()) return true;
      release = claimExtensionSend(runId);
      return release === false;
    },
    onEmptyHold: () => {
      if (release) release();
    },
  };
}

/**
 * A turn-port run whose words stay at their source started no turn: it goes
 * back to the space side, which hands it over again for a new launch (§6.2).
 *
 * @param plan - The message.
 */
export function handBackRun(plan: Pick<DispatchPlan, 'runId'>): void {
  feedRun(plan, 'hand back', (feed, runId) => feed.handBack(runId));
}

/**
 * The run of a queue row this process is adopting.
 *
 * @param sessionId - The chat, by any id it answers to.
 * @param queueMessageId - The row.
 */
export function adoptRun(sessionId: string, queueMessageId: string): AdoptedRun | undefined {
  return toRuns(
    'adopt',
    (feed) => feed.runOfQueueRow({ chatKey: queueKeyOf(sessionId), queueMessageId }),
    undefined
  );
}

/**
 * Whether a launch may go on, as the record answers it: first the launch gate
 * (spec §7.5: no run a restart ended that recovery has not decided, no
 * continuation still to make or start, unless this is it), then
 * transition 4, only when no other run of the chat is `started` or `running`.
 * A launch the gate holds re-parks as one behind a live run does, and is
 * woken by `schedulePump` when the gate clears.
 *
 * @param plan - The launching message.
 */
export function launchVerdictOf(plan: DispatchPlan): LaunchVerdict {
  const { runId } = plan;
  if (launchGateHolds(plan.sessionKey, runId)) return { kind: 'busy' };
  if (runId === undefined) return { kind: 'starting' };
  return toRuns('launch', (feed) => feed.launchBegins(runId), { kind: 'starting' });
}

/**
 * A run of `plan` moves, if it has one.
 *
 * @param plan - The message.
 * @param what - The moment, for the log line.
 * @param write - The write, given the plan's run id.
 */
export function feedRun(
  plan: Pick<DispatchPlan, 'runId'>,
  what: string,
  write: (feed: DispatcherRunFeed, runId: string) => void
): void {
  const { runId } = plan;
  if (runId === undefined) return;
  toRuns(what, (feed) => write(feed, runId), undefined);
}

/**
 * How a `turn_end` the projector just ingested ended the turn, read off the
 * status it settled to (§4.4): a stop the runtime's own `turn_end` reported,
 * a failure, or a turn that finished. A turn that hit a usage limit is told
 * apart by the store, which knows when the turn started.
 *
 * @param sessionId - The projector's id.
 */
function observedTurnEnd(sessionId: string): ObservedTurnEnd | undefined {
  const status = peekProjector(sessionId)?.getStatus();
  if (!status) return undefined;
  const ending =
    status.lifecycle === 'interrupted'
      ? 'stopped'
      : status.lifecycle === 'error'
        ? 'failed'
        : 'completed';
  const limit = status.limit;
  return {
    ending,
    ...(limit && limit.state === 'limited' ? { limitSince: limit.since } : {}),
  };
}

/**
 * The projector's boundary listener: at `turn_end`, record the ending on the
 * chat's `started` or `running` run at once, before its status moves at
 * settle (§4.7). A kill between the two must not read as `process_died`.
 *
 * @param sessionId - The session that reached a boundary.
 * @param kind - Which boundary.
 */
export function recordTurnEnd(sessionId: string, kind: TurnBoundaryKind): void {
  if (kind !== 'turn_end' || !turnFacts()) return;
  const observed = observedTurnEnd(sessionId);
  if (!observed) return;
  toRuns('turn_end', (feed) => feed.turnEnded(queueKeyOf(sessionId), observed), undefined);
}
