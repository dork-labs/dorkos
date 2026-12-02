/**
 * A room turn's after-turn line, decided once per run chain (spec
 * `turns-survive-restarts` §3.10, §6.2; T10b-2).
 *
 * Two writers reach it. The turn's frame decides as soon as the turn is over,
 * with what only it saw (a failure's text, a pause mid-turn, a re-seat). The
 * outbox's `post_room_outcome` decides after a restart, or once the frame is
 * gone, from the saved facts alone: the run's ending and what the chain
 * answered with (`turn-answers.ts`). Both call {@link decideOutcome}, and both
 * write under the chain's one key, so the room gets one line for one turn.
 *
 * @module services/rooms/room-trigger/outcome
 */
import type { Room, RoomEntry } from '@dorkos/shared/room-schemas';
import type { RoomLine, RoomOutcomePayload, TurnRun } from '../../runs/index.js';
import type { TurnCut } from '../notices/notice-copy.js';
import type { NoticeSubject, RoomTurnUnanswered, SilenceContext } from '../notices/notice-log.js';
import type { TriggerTarget } from '../room-claims.js';
import type { RoomTriggerDispatcher } from '../room-trigger.js';
import { roomOutcomeKey } from '../turn-answers/turn-answers.js';
import { logger } from '../../../lib/logger.js';

/** What a turn's chain did, as the room's line reads it. */
export interface OutcomeFacts {
  /** A person stopped it: the halt wrote its own line. */
  halted: boolean;
  /** Why the turn gave no answer, when it ended without one. */
  unanswered?: RoomTurnUnanswered;
  /** Some attempt in the chain posted, reacted or answered privately. */
  answered: boolean;
  /** The chain ended cut and was not carried on, as its record says. */
  cut?: TurnCut;
}

/** The room's line for one turn. */
export type RoomOutcome =
  | { line: 'none' }
  | { line: 'silence'; reason: RoomTurnUnanswered }
  | { line: 'cut'; cut: TurnCut }
  | { line: 'declined' };

/**
 * The room's line for a turn, first rule that applies. A turn that broke says
 * so even when it posted first, as it always has; a cut turn says so only when
 * no attempt of its chain answered; a turn that ended quietly is the
 * `agent_declined` case, which writes only when a person asked.
 *
 * @param facts - What the chain did.
 */
export function decideOutcome(facts: OutcomeFacts): RoomOutcome {
  if (facts.halted || facts.unanswered === 'busy') return { line: 'none' };
  if (facts.unanswered) return { line: 'silence', reason: facts.unanswered };
  if (facts.answered) return { line: 'none' };
  if (facts.cut) return { line: 'cut', cut: facts.cut };
  return { line: 'declined' };
}

/**
 * Write a decided line under the chain's key. Nothing for `none`.
 *
 * @param self - The dispatcher.
 * @param where - The room, the entry the turn answered, and who it is about.
 * @param outcome - The decided line.
 * @param dispatchId - The turn's dispatch, or `null` when no frame is open.
 * @param context - What the writer knows beside it, with the key.
 */
export function writeOutcome(
  self: RoomTriggerDispatcher,
  where: { room: Room; entry: RoomEntry; agent: NoticeSubject },
  outcome: RoomOutcome,
  dispatchId: string | null,
  context: SilenceContext
): void {
  const { room, entry, agent } = where;
  if (outcome.line === 'silence') {
    self.notices.reportSilence(room, entry, agent, outcome.reason, dispatchId, context);
  } else if (outcome.line === 'cut') {
    self.notices.reportSilence(room, entry, agent, 'failed', dispatchId, {
      ...context,
      cut: outcome.cut,
    });
  } else if (outcome.line === 'declined') {
    self.notices.reportDeclined(room, entry, agent, dispatchId, false, context);
  }
}

/**
 * The run chain of a trigger's turn, from the run its frame was let go for.
 *
 * @param self - The dispatcher.
 * @param target - The claimed turn.
 */
export function chainOf(self: RoomTriggerDispatcher, target: TriggerTarget): string | undefined {
  return target.port ? self.line?.get(target.port.runId)?.chainId : undefined;
}

/**
 * The key a trigger's line is written under, as a notice's context.
 *
 * @param self - The dispatcher.
 * @param target - The claimed turn.
 */
export function outcomeKeyOf(
  self: RoomTriggerDispatcher,
  target: TriggerTarget
): Pick<SilenceContext, 'sourceKey' | 'failed'> {
  const chainId = chainOf(self, target);
  if (chainId === undefined) return {};
  // A line that could not be written is left to the outbox: the frame does not mark it decided.
  return { sourceKey: roomOutcomeKey(chainId), failed: () => (target.lineFailed = true) };
}

/**
 * The frame has decided its turn's line at turn_end: written under the chain's
 * key, or none (an answer, a halt, a damped line). A line written under the key
 * saves `settled` in its own write (`room-system-posts.ts`); a decision for none
 * saves it here, in its own. The outbox runs only once the run is recorded ended
 * (long after turn_end while background work drains), finds it decided and
 * writes nothing; the line itself never waits for that. A line that could not
 * be written is not marked: the outbox writes it. When the run has already
 * ended, its effect is ended here with the chain's answers.
 *
 * @param self - The dispatcher.
 * @param target - The claimed turn.
 */
export function frameDecided(self: RoomTriggerDispatcher, target: TriggerTarget): void {
  const chainId = chainOf(self, target);
  const roomId = target.port ? self.line?.holdOf(target.port.runId)?.roomId : undefined;
  if (chainId === undefined || roomId === undefined || target.lineFailed) return;
  const { turnAnswers } = self.deps.store;
  // Never thrown into the frame's release: the outbox is the backstop for a decision not saved.
  try {
    turnAnswers.stamp({
      chainId,
      roomId,
      authorId: target.authorId,
      how: 'settled',
      refId: chainId,
    });
    self.line?.settleOutcome(chainId, () => turnAnswers.forget(chainId));
  } catch (err) {
    logger.warn('[rooms] could not save that a turn decided its line', {
      roomId,
      authorId: target.authorId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * The saved facts of a chain whose line nobody here has written: the outbox's
 * reading, after a restart or once the frame is gone.
 *
 * @param run - The chain's last run.
 * @param answered - Whether any attempt answered.
 * @param cut - Set when the chain ended cut and was not carried on.
 */
export function savedFacts(run: TurnRun, answered: boolean, cut?: TurnCut): OutcomeFacts {
  // A halt or a leave that took a continuation back wrote its own line (M1).
  const tookBack = run.endingDetail.cancelledBecause;
  const halted =
    run.ending === 'stopped' ||
    (run.endingDetail.stopRequests?.length ?? 0) > 0 ||
    tookBack === 'halted' ||
    tookBack === 'left';
  const broke = run.ending === 'failed' || run.ending === 'limited' || run.ending === 'refused';
  return {
    halted,
    answered,
    ...(broke ? { unanswered: 'failed' as const } : {}),
    ...(cut !== undefined ? { cut } : {}),
  };
}

/**
 * Write a chain's line from saved facts (`post_room_outcome`'s owner): what the
 * run's record says and what the chain answered with. `later` while this
 * process still has the turn's frame open, which writes the line itself.
 * Nothing for a run whose trigger was never picked, or a room gone or archived.
 *
 * @param self - The dispatcher.
 * @param owed - The chain, its last run, and what cut it.
 */
export function postSavedOutcome(
  self: RoomTriggerDispatcher,
  owed: RoomOutcomePayload
): 'posted' | 'later' {
  if (self.frames.has(owed.runId)) return 'later';
  const { store, authors } = self.deps;
  // The frame decided this chain's line at turn_end: nothing more to write.
  if (store.turnAnswers.settled(owed.chainId)) return 'posted';
  const run = self.line?.get(owed.runId);
  const hold = self.line?.holdOf(owed.runId);
  const room = hold ? store.getRoom(hold.roomId) : null;
  const entry = room && hold?.pick ? store.getEntryById(room.id, hold.pick) : null;
  if (!run || !hold || !room || room.archived || !entry) return 'posted';
  const facts = savedFacts(run, store.turnAnswers.answered(owed.chainId), owed.cut);
  const displayName = authors.getById(hold.authorId)?.displayName ?? hold.displayName;
  const agent = { authorId: hold.authorId, displayName };
  const keyed = { sourceKey: roomOutcomeKey(owed.chainId) };
  writeOutcome(self, { room, entry, agent }, decideOutcome(facts), null, keyed);
  return 'posted';
}

/**
 * Register the room as the owner of its chains' owed lines, through the space face.
 *
 * @param self - The dispatcher.
 * @param line - The space face.
 * @returns Unregister.
 */
export function connectOutcome(self: RoomTriggerDispatcher, line: RoomLine): () => void {
  return line.registerOutcome({
    post: (owed) => postSavedOutcome(self, owed),
    forget: (chainId) => self.deps.store.turnAnswers.forget(chainId),
    chains: () => self.deps.store.turnAnswers.chains(),
  });
}
