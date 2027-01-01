/**
 * A side turn whose agent moved to another computer (spec
 * `space-computer-contract` §9; step W20): a hand-off, a welcome back or a
 * private message. Before its turn is built the seat moves to a new chat, in
 * one write, and the turn goes there.
 *
 * - **No waiting run to move**: a side turn holds the seat's claim instead.
 * - **While the agent is still moving it is busy**, so its caller asks again
 *   within its own time.
 * - **A check that fails runs no turn**, and its caller says so its own way.
 *
 * @module services/rooms/room-trigger/aside-after-move
 */
import { logError, logger } from '../../../lib/logger.js';
import { tellSeatFollowers } from '../reseat/seat-followers.js';
import { getRoomSeatPlaces, type MoveSeat } from '../reseat/seat-places.js';
import type { RoomTriggerDispatcher } from '../room-trigger.js';
import type { AsideResult, AsideRun } from './aside.js';
import { placedSeatOf } from './moved-agent.js';

const BUSY: AsideResult = { outcome: 'busy', text: null };
const UNREAD: AsideResult = { outcome: 'refused', why: 'session', text: null };

/**
 * Put a side turn's seat where its agent is.
 *
 * @param self - The dispatcher.
 * @param input - The side turn, its claim held and its seat checked. Its chat is the new one after
 *   a move.
 * @returns `undefined` when the turn can go, or how it ended with no turn run.
 */
export async function seatForAside(
  self: RoomTriggerDispatcher,
  input: AsideRun
): Promise<AsideResult | undefined> {
  const places = getRoomSeatPlaces();
  if (!places) return undefined;
  const { authorId, agentPath, sessionId } = input;
  const roomId = input.room.id;
  let write: MoveSeat;
  try {
    const seat = placedSeatOf(self, { roomId, authorId, agentPath, sessionId });
    const place = places.placeOf(seat);
    if (place === 'takes_turns') return undefined;
    if (place !== 'left') return BUSY;
    write = await places.prepareMove(seat);
  } catch (err) {
    return endedMeanwhile(self, input) ?? unread(input, err);
  }
  // Nothing waits from here to the write: what ended the turn meanwhile moves nothing.
  const ended = endedMeanwhile(self, input);
  if (ended) return ended;
  let chat: string | null;
  try {
    chat = write(() => undefined);
  } catch (err) {
    return unread(input, err);
  }
  // The seat or its agent changed since: asked again, as a move under way is.
  if (chat === null) return BUSY;
  input.sessionId = chat;
  self.noteSessionBound(roomId, authorId, chat);
  tellSeatFollowers(self.deps.store, {
    roomId,
    authorId,
    fromSessionId: sessionId,
    toSessionId: chat,
    agentMoved: true,
  });
  return undefined;
}

/** How a side turn ended while its seat was being read, or `undefined` while it still stands. */
function endedMeanwhile(self: RoomTriggerDispatcher, input: AsideRun): AsideResult | undefined {
  const { store } = self.deps;
  if (self.wasHalted(input.dispatchId)) return { outcome: 'halted', text: null };
  const room = store.getRoom(input.room.id);
  if (
    !room ||
    room.archived ||
    !store.getMember(room.id, input.authorId) ||
    self.claimed.get(input.key)?.dispatchId !== input.dispatchId ||
    input.validateTarget?.() === false
  )
    return { outcome: 'refused', why: 'gone', text: null };
  if (input.admissionDeadlineAt !== undefined && Date.now() >= input.admissionDeadlineAt)
    return { outcome: 'refused', why: 'deadline', text: null };
  return undefined;
}

/** Log why a side turn's seat could not be read or moved. */
function unread(input: AsideRun, err: unknown): AsideResult {
  logger.warn('[rooms] a side turn did not start: its chat could not be checked', {
    roomId: input.room.id,
    authorId: input.authorId,
    ...logError(err),
  });
  return UNREAD;
}
