/**
 * A waiting run whose agent moved to another computer (spec
 * `space-computer-contract` §9; step W20): before its turn is built, the
 * member's seat moves to a new chat, and the run with it, in one write.
 *
 * - **Asked before the claim and the frame**, so a room where nobody moved
 *   waits for nothing here.
 * - **Nothing is awaited between the write and the claim**: {@link prepareSeat}
 *   is the one wait, and {@link moveSeat} asks everything again after it.
 * - **A continuation never moves.** Its turn began in its chat, so it ends
 *   there, and its chain's own line says so.
 * - **A check that fails starts nothing**, and the room hears it once.
 *
 * @module services/rooms/room-trigger/seat-after-move
 */
import { logError, logger } from '../../../lib/logger.js';
import type { BuiltTurn } from '../../runs/index.js';
import { tellSeatFollowers } from '../reseat/seat-followers.js';
import { getRoomSeatPlaces, type MoveSeat, type PlacedSeat } from '../reseat/seat-places.js';
import type { RoomTriggerDispatcher } from '../room-trigger.js';
import { collectionOf, type OwedRun } from './owed-run.js';

/** Why a run whose chat its agent left ends: the word the run record uses (`run-types.ts`). */
const LEFT_BEHIND = 'chat_left_behind';

/**
 * Whether a run's turn can be built where its seat's chat is, or the seat has
 * to move first. Never waits.
 *
 * @param self - The dispatcher.
 * @param owed - The run.
 * @returns `undefined` when it can go, the seat to move, or the run's answer.
 */
export function seatInTheWay(
  self: RoomTriggerDispatcher,
  { run, hold }: OwedRun
): { move: PlacedSeat } | { answer: BuiltTurn } | undefined {
  const places = getRoomSeatPlaces();
  if (!places) return undefined;
  const { roomId, authorId, agentPath } = hold;
  const continues = run.continuesRunId !== null;
  const seat: PlacedSeat = {
    roomId,
    authorId,
    sessionId: continues
      ? run.sessionId
      : (self.deps.store.getRoomSession(roomId, authorId) ?? run.sessionId),
    agentId: self.deps.agents.byPath(agentPath)?.id ?? run.agentId ?? undefined,
  };
  try {
    const place = places.placeOf(seat);
    if (place === 'takes_turns') return undefined;
    if (place !== 'left') return { answer: { kind: 'busy', wait: place.wait } };
    return continues ? { answer: { kind: 'nothing', why: LEFT_BEHIND } } : { move: seat };
  } catch (err) {
    return { answer: checkFailed(self, { run, hold }, err) };
  }
}

/**
 * Read what the seat's new chat needs.
 *
 * @param self - The dispatcher.
 * @param owed - The run.
 * @param seat - The seat to move.
 * @returns The write that moves it, or the run's answer when it could not be read.
 */
export async function prepareSeat(
  self: RoomTriggerDispatcher,
  owed: OwedRun,
  seat: PlacedSeat
): Promise<{ write: MoveSeat } | { answer: BuiltTurn }> {
  try {
    return { write: await getRoomSeatPlaces()!.prepareMove(seat) };
  } catch (err) {
    // What ended the run meanwhile wrote its own line.
    const now = owedNow(self, owed.run.id);
    return { answer: now ? checkFailed(self, now, err) : { kind: 'nothing', why: 'withdrawn' } };
  }
}

/**
 * Move the seat and the run to a new chat, after asking again all that the wait
 * before it may have changed. Never waits.
 *
 * @param self - The dispatcher.
 * @param runId - The run.
 * @param write - The write {@link prepareSeat} answered.
 * @param askAgain - The run's own checks: its answer when nothing is owed any more.
 * @returns The run and what it holds, as saved now in the new chat, or its answer.
 */
export function moveSeat(
  self: RoomTriggerDispatcher,
  runId: string,
  write: MoveSeat,
  askAgain: (owed: OwedRun) => BuiltTurn | undefined
): OwedRun | { answer: BuiltTurn } {
  const owed = owedNow(self, runId);
  if (!owed) return { answer: { kind: 'nothing', why: 'withdrawn' } };
  const ended = askAgain(owed);
  if (ended) return { answer: ended };
  let chat: string | null;
  try {
    chat = write((newSessionId) => {
      // Last in the write: whoever watches the run hears of no move that is undone.
      if (!self.line?.moveToChat(runId, newSessionId)) {
        throw new Error('The waiting run would not move to the seat’s new chat.');
      }
    });
  } catch (err) {
    return { answer: checkFailed(self, owed, err) };
  }
  // The seat or its agent changed since: asked again soon, as a move under way is.
  if (chat === null) return { answer: { kind: 'busy', wait: 'moving' } };
  // A hand-off or a private message waiting on this seat waits on its new chat now.
  tellSeatFollowers(self.deps.store, {
    roomId: owed.hold.roomId,
    authorId: owed.hold.authorId,
    fromSessionId: owed.run.sessionId,
    toSessionId: chat,
    agentMoved: true,
  });
  return owedNow(self, runId) ?? { answer: { kind: 'nothing', why: 'withdrawn' } };
}

/** The run as saved now, while it still waits. */
function owedNow(self: RoomTriggerDispatcher, runId: string): OwedRun | undefined {
  const run = self.line?.get(runId);
  const hold = self.line?.holdOf(runId);
  return run?.status === 'queued' && hold ? { run, hold } : undefined;
}

/** End a run whose seat could not be read or moved, with the room's one line for it. */
function checkFailed(self: RoomTriggerDispatcher, { run, hold }: OwedRun, err: unknown): BuiltTurn {
  logger.warn('[rooms] a turn did not start: its chat could not be checked', {
    roomId: hold.roomId,
    authorId: hold.authorId,
    runId: run.id,
    ...logError(err),
  });
  const room = self.deps.store.getRoom(hold.roomId);
  const entry = room && collectionOf(self, room, hold).entries.at(-1)?.entry;
  // A continuation's chain writes its own line.
  if (room && entry && run.continuesRunId === null) {
    const displayName = self.deps.authors.getById(hold.authorId)?.displayName ?? hold.displayName;
    const agent = { authorId: hold.authorId, displayName };
    self.notices.reportSilence(room, entry, agent, 'unavailable', null, {
      sourceKey: `seat-check:${run.id}`,
    });
  }
  return { kind: 'nothing', why: 'seat_unread' };
}
