/**
 * The room turn a calling chat is answering in, as the server recorded it when
 * the turn was dispatched (spec `computer-side-starts-alone` §5.11). The room
 * write reads its turn, folder and copy of the room's files from here, never
 * from its input, so an inner call cannot name a turn or a folder of its own.
 *
 * The record is the session side's (`session/browser-seat/ui-turn-facts.ts`);
 * startup hands its reader in, so the rooms import nothing from the session
 * side. With no reader, no chat is in a room turn.
 *
 * @module services/rooms/seat/seat-room-turn
 */

/** One chat's current room turn, as the trigger recorded it. */
interface SeatRoomTurn {
  /** The room the turn is answering in. */
  readonly roomId: string;
  /** The turn's dispatch id, which the room's per-turn ceiling counts. */
  readonly turnId: string;
  /** The folder the turn was placed in. */
  readonly cwd?: string;
  /** The agent's copy of the room's files, when the room has files of its own. */
  readonly worktree?: string;
  /** Commits ahead of main in that copy, or `null` when git could not say. */
  readonly aheadOfMain?: number | null;
}

let reader: ((sessionId: string) => SeatRoomTurn | undefined) | undefined;

/**
 * Hand in the server's record of each chat's room turn. Startup calls it once;
 * a test that drives a room turn calls it with the same record.
 *
 * @param read - The record's read by chat id, or `undefined` to clear it.
 */
export function setSeatRoomTurnReader(
  read: ((sessionId: string) => SeatRoomTurn | undefined) | undefined
): void {
  reader = read;
}

/**
 * The calling chat's room turn, when it is answering in one.
 *
 * @param sessionId - The calling chat, from the verified context.
 */
export function seatRoomTurnOf(sessionId: string): SeatRoomTurn | undefined {
  return reader?.(sessionId);
}
