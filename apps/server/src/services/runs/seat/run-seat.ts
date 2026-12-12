/**
 * The room seat a run's chat held when the run was created (spec
 * `computer-side-starts-alone` §5.1, condition 3; step C11-3).
 *
 * Read from `room_sessions` inside the transaction that inserts the run
 * ({@link RunStore.create}, the run record's one writer, which every door
 * goes through: a room turn, a person typing in a seat chat, a hand-off, a
 * continuation, a run after a reseat), and never written again. Nothing the
 * computer or a hook sends reaches it. The run rule checks the room's live
 * membership against it on every DorkOS tool call the run makes, so a chat
 * whose agent left the room, whose seat moved, or whose room was archived or
 * deleted takes no more calls, whatever the seat row says now.
 *
 * - No seat row: a chat that holds no seat (a direct chat), both columns NULL.
 *   A new run in a chat after its agent left the room is one, by definition.
 * - One seat row: its room and agent.
 * - A read that fails, or more than one seat for the chat: the unknown mark
 *   (both columns `''`), which the run rule refuses. Never NULL for a read
 *   that could not tell.
 *
 * @module services/runs/seat/run-seat
 */
import { inArray, roomSessions, type Db } from '@dorkos/db';
import { logger } from '../../../lib/logger.js';
import type { RunSeat } from '../run-types.js';

/** The stored value of the unknown mark, in both columns. */
const UNKNOWN = '';

/** The two run record columns a run's seat is stored in. */
export interface RunSeatColumns {
  seatRoomId: string | null;
  seatAuthorId: string | null;
}

/**
 * The seat columns for a new run of the chat, read now.
 *
 * @param db - The machine store, inside the insert's transaction.
 * @param chatIds - Every id the chat is known by at the insert.
 */
export function seatColumnsAt(db: Db, chatIds: readonly string[]): RunSeatColumns {
  try {
    const seats = db
      .select({ roomId: roomSessions.roomId, authorId: roomSessions.authorId })
      .from(roomSessions)
      .where(inArray(roomSessions.sessionId, [...new Set(chatIds)]))
      .all();
    if (seats.length === 0) return { seatRoomId: null, seatAuthorId: null };
    if (seats.length === 1)
      return { seatRoomId: seats[0]!.roomId, seatAuthorId: seats[0]!.authorId };
  } catch (error) {
    logger.warn('[runs] could not read a new run’s room seat; its tool calls will be refused', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
  return { seatRoomId: UNKNOWN, seatAuthorId: UNKNOWN };
}

/**
 * A stored row's seat, as the run record answers it.
 *
 * @param columns - The row's two seat columns.
 */
export function seatOfRow(columns: RunSeatColumns): RunSeat {
  const { seatRoomId, seatAuthorId } = columns;
  if (seatRoomId === null && seatAuthorId === null) return null;
  if (!seatRoomId || !seatAuthorId) return 'unknown';
  return { roomId: seatRoomId, authorId: seatAuthorId };
}
