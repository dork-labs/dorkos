/**
 * The server's one room seat mover: built by startup (`startup/accounts/room-seat-mover.ts`)
 * and read by the room dispatcher and `rooms.reseat`.
 *
 * @module services/rooms/reseat/seat-mover-slot
 */
import type { RoomSeatMover } from './seat-mover.js';

let current: RoomSeatMover | null = null;

/** The server's seat mover, or `null` before the rooms step built it (and in tests). */
export function getRoomSeatMover(): RoomSeatMover | null {
  return current;
}

/**
 * Install the server's seat mover, or `null` to take it away.
 *
 * @param mover - The mover.
 */
export function setRoomSeatMover(mover: RoomSeatMover | null): void {
  current = mover;
}
