/**
 * The chat a turn in a Direct chat starts in, for a caller that starts it
 * itself: a person's to-do (spec `space-computer-contract` §9; step W20). When
 * the agent moved to another computer, its seat moves to a new chat in the very
 * write that starts the turn, so neither is ever saved without the other.
 *
 * @module services/rooms/direct-chat/direct-turn-seat
 */
import { tellSeatFollowers } from '../reseat/seat-followers.js';
import { getRoomSeatPlaces, type PlacedSeat, type SeatPlace } from '../reseat/seat-places.js';

/** A Direct chat's seat, ready for one turn. */
export interface DirectTurnSeat {
  /** Whether the seat still stands where it was read. Never waits, never throws. */
  stillHolds(): boolean;
  /**
   * The chat the turn starts in, moving the seat there first when its agent left the old one.
   * Called once, inside the write that starts the turn.
   *
   * @returns The chat, or `null` with nothing written when the seat or its agent changed.
   * @throws When it can't be saved: nothing moved.
   */
  take(): string | null;
  /** Called once that write is saved: what waits on the seat follows it. */
  taken(): void;
}

/**
 * Read where a Direct chat's seat stands, and what moving it needs.
 *
 * @param store - The room store whose seat it is.
 * @param seat - The seat.
 * @throws When it can't be read, or its agent can't take a turn yet: nothing starts.
 */
export async function directTurnSeat(store: object, seat: PlacedSeat): Promise<DirectTurnSeat> {
  const placeNow = (): SeatPlace => getRoomSeatPlaces()?.placeOf(seat) ?? 'takes_turns';
  const place = placeNow();
  if (typeof place !== 'string') throw new Error('The agent can’t take turns right now.');
  const write =
    place === 'left' ? await getRoomSeatPlaces()!.prepareMove(seat) : () => seat.sessionId;
  let chat: string | null = null;
  return {
    stillHolds: () => {
      try {
        return placeNow() === place;
      } catch {
        // The next pass asks again, and says why when it still can't be read.
        return false;
      }
    },
    take: () => (chat = write(() => undefined)),
    taken: () => {
      if (chat === null || chat === seat.sessionId) return;
      const { roomId, authorId, sessionId } = seat;
      tellSeatFollowers(store, {
        roomId,
        authorId,
        fromSessionId: sessionId,
        toSessionId: chat,
        agentMoved: true,
      });
    },
  };
}
