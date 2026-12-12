/**
 * Whether a run's chat has ended, for every DorkOS tool call the run makes
 * (spec `computer-side-starts-alone` §5.1, condition 3; C11-3).
 *
 * Read from the space's own records at the moment of each call. A chat has
 * ended when:
 *
 * - **the seat the run was created in is gone.** The run record keeps the
 *   room and agent of the seat its chat held when the run was created
 *   (`TurnRun.seat`, `services/runs/seat/run-seat.ts`, written once from the
 *   seat row). At the call the room must still exist and not be archived, the
 *   agent must still be its member, and that seat must still be this chat's:
 *   live membership, keyed by the agent and the room, never by how the chat
 *   began. A seat the record could not read (`'unknown'`) has ended;
 * - **the space moved it to a new chat.** A `chat_links` row names it as the
 *   old chat. Only the space writes those rows: a move to another runtime or
 *   account (`ChatLinkStore.saveMove`) and the canonical re-key
 *   (`rekeyChatLinksWithin`), never anything a computer reports (Security,
 *   C11-3 note 2).
 *
 * A run created in a chat that held no seat (a direct chat) has no seat to
 * lose (a declared difference): a stop, a pause and the deadline still end
 * its background work.
 *
 * @module startup/agent-tool-reach/chat-ended
 */
import { and, chatLinks, eq, inArray, roomMembers, rooms, roomSessions, type Db } from '@dorkos/db';
import type { RunSeat } from '../../services/runs/run-types.js';
import { primaryOf } from '../../services/session/resolution/session-key-registry.js';
import { chatKeyOf } from '../../services/session/turn-port/index.js';

/**
 * Whether a run's chat has ended. A read that fails throws, and the caller
 * refuses the call.
 *
 * @param db - The machine store.
 * @param chatId - The chat, by any id it answers to.
 * @param seat - The seat the run was created in, as its record keeps it.
 */
export function chatHasEnded(db: Db, chatId: string, seat: RunSeat): boolean {
  const ids = [...new Set([chatId, chatKeyOf(chatId), primaryOf(chatId)])];
  const moved = db
    .select({ to: chatLinks.toSessionId })
    .from(chatLinks)
    .where(inArray(chatLinks.fromSessionId, ids))
    .get();
  if (moved) return true;
  if (seat === null) return false;
  if (seat === 'unknown') return true;
  const room = db
    .select({ archived: rooms.archived })
    .from(rooms)
    .where(eq(rooms.id, seat.roomId))
    .get();
  if (!room || room.archived) return true;
  const member = db
    .select({ authorId: roomMembers.authorId })
    .from(roomMembers)
    .where(and(eq(roomMembers.roomId, seat.roomId), eq(roomMembers.authorId, seat.authorId)))
    .get();
  if (!member) return true;
  const held = db
    .select({ sessionId: roomSessions.sessionId })
    .from(roomSessions)
    .where(and(eq(roomSessions.roomId, seat.roomId), eq(roomSessions.authorId, seat.authorId)))
    .get();
  // The seat moved to another chat (a reseat): this one no longer holds it.
  return !held || !ids.includes(held.sessionId);
}
