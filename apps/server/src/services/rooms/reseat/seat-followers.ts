/**
 * Who is told when an agent's seat moves to another chat, so work that waits on
 * the seat keeps its hold on it: a hand-off, a private message.
 *
 * @module services/rooms/reseat/seat-followers
 */
import { logError, logger } from '../../../lib/logger.js';

/** A seat that moved: whose it is, and the chats it left and took. */
export interface FollowedSeat {
  roomId: string;
  authorId: string;
  fromSessionId: string;
  toSessionId: string;
  /** Set when the seat moved because its agent is on another computer now. */
  agentMoved?: true;
}

/** Who is told, per room store: every part of one rooms domain holds the same one. */
const followersOf = new WeakMap<object, Set<(seat: FollowedSeat) => void>>();

/**
 * Tell `follow` each time a seat moves, in the same step as the move.
 *
 * @param store - The room store whose seats they are.
 * @param follow - Told the seat; must not throw.
 * @returns A function that stops telling it.
 */
export function onSeatFollowed(store: object, follow: (seat: FollowedSeat) => void): () => void {
  const followers = followersOf.get(store) ?? new Set();
  followersOf.set(store, followers.add(follow));
  return () => void followers.delete(follow);
}

/**
 * Say that a seat moved to another chat, once that is saved. Never throws: the move stands, so one
 * that can't follow is logged, and the rest still hear of it.
 *
 * @param store - The room store whose seat it is.
 * @param seat - The seat, and the chats it left and took.
 */
export function tellSeatFollowers(store: object, seat: FollowedSeat): void {
  for (const follow of followersOf.get(store) ?? []) {
    try {
      follow(seat);
    } catch (err) {
      logger.warn('[rooms] something waiting on a seat did not follow it to its new chat', {
        roomId: seat.roomId,
        authorId: seat.authorId,
        ...logError(err),
      });
    }
  }
}
