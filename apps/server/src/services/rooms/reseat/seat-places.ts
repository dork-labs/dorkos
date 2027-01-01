/**
 * Where a room seat's chat takes its turns, and the seat's move to a new chat
 * once its agent moved to another computer (spec `space-computer-contract` §9;
 * step W20). The rooms ask; startup answers
 * (`startup/computers/moved-chats/room-seat-places.ts`), since the placements
 * and the chats' rows are not the rooms' own.
 *
 * @module services/rooms/reseat/seat-places
 */
import type { WaitReason } from '@dorkos/shared/turn-port';

/** One agent's seat in one room, with the chat it is read on. */
export interface PlacedSeat {
  readonly roomId: string;
  readonly authorId: string;
  readonly sessionId: string;
  /** The agent, when its id is known. */
  readonly agentId: string | undefined;
}

/**
 * Where a seat's chat stands: it takes turns, it stays for good where its agent
 * no longer is, or that is not settled yet and the turn waits.
 */
export type SeatPlace = 'takes_turns' | 'left' | { readonly wait: WaitReason };

/**
 * Move a prepared seat to a new chat, in one write with no wait in it.
 *
 * @param also - Written in the same transaction, with the new chat. If it throws, nothing moved.
 * @returns The new chat, or `null` with nothing written when the seat or its agent changed since.
 * @throws When anything cannot be read or saved: then nothing moved.
 */
export type MoveSeat = (also: (newSessionId: string) => void) => string | null;

/** What the rooms ask about a seat whose agent may have moved. */
export interface RoomSeatPlaces {
  /**
   * Where the seat's chat stands now. Never waits.
   *
   * @param seat - The seat.
   * @throws When it cannot be read.
   */
  placeOf(seat: PlacedSeat): SeatPlace;
  /**
   * Read what the seat's new chat needs, and answer the one write that moves the seat there.
   *
   * @param seat - The seat, whose chat stays behind.
   * @throws When it cannot be read: the seat stays.
   */
  prepareMove(seat: PlacedSeat): Promise<MoveSeat>;
}

let current: RoomSeatPlaces | null = null;

/** The server's reader, or `null` before the rooms step built it (and in tests): no seat ever moves. */
export function getRoomSeatPlaces(): RoomSeatPlaces | null {
  return current;
}

/**
 * Install the server's reader, or `null` to take it away.
 *
 * @param places - The reader.
 */
export function setRoomSeatPlaces(places: RoomSeatPlaces | null): void {
  current = places;
}
