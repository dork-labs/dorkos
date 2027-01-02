/**
 * Whether a seat's agent has moved to another computer, as the rooms ask it
 * outside a waiting run (spec `space-computer-contract` §9; step W20).
 *
 * @module services/rooms/room-trigger/moved-agent
 */
import { logError, logger } from '../../../lib/logger.js';
import { getRoomSeatPlaces, type PlacedSeat } from '../reseat/seat-places.js';
import type { RoomTriggerDispatcher } from '../room-trigger.js';

/** A seat, by the agent's home. */
interface HomeSeat {
  readonly roomId: string;
  readonly authorId: string;
  readonly agentPath: string;
  readonly sessionId: string;
}

/**
 * The seat as its place is asked for: with the agent the directory names now.
 *
 * @param self - The dispatcher.
 * @param seat - The seat.
 */
export function placedSeatOf(self: RoomTriggerDispatcher, seat: HomeSeat): PlacedSeat {
  const { roomId, authorId, agentPath, sessionId } = seat;
  return { roomId, authorId, sessionId, agentId: self.deps.agents.byPath(agentPath)?.id };
}

/**
 * Whether a seat's chat no longer takes its turns where it is, or that can't
 * be told: nothing else may move the seat then. Never waits, never throws.
 *
 * @param self - The dispatcher.
 * @param seat - The seat; one with no chat yet has nothing to leave behind.
 */
export function agentMoved(
  self: RoomTriggerDispatcher,
  seat: Omit<HomeSeat, 'sessionId'> & { readonly sessionId: string | null }
): boolean {
  const places = getRoomSeatPlaces();
  if (!places || seat.sessionId === null) return false;
  try {
    const placed = placedSeatOf(self, { ...seat, sessionId: seat.sessionId });
    return places.placeOf(placed) !== 'takes_turns';
  } catch (err) {
    logger.warn('[rooms] a seat stays as it is: its chat could not be checked', {
      roomId: seat.roomId,
      authorId: seat.authorId,
      ...logError(err),
    });
    return true;
  }
}
