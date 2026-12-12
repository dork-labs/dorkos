/**
 * Whether a run's chat has ended, for its background work's DorkOS tool calls
 * (spec `computer-side-starts-alone` §5.1, condition 3; C11-3).
 *
 * Read from the space's own records at the moment of each call, never from
 * anything kept when the run started (Security, C11-3 note 1). A chat has
 * ended when:
 *
 * - **its room seat is gone.** The chat is an agent's seat in a room whose
 *   room is archived or gone, or whose agent is no longer a member. Removing a
 *   member deletes its seat row (`RoomStore.removeMember`, the departed-seat
 *   store), so a chat that a room started (`session_metadata.launch_origin =
 *   'room'`, written once, never overwritten) and that is no room's seat any
 *   more has lost its seat too;
 * - **the space moved it to a new chat.** A `chat_links` row names it as the
 *   old chat. Only the space writes those rows: a move to another runtime or
 *   account (`ChatLinkStore.saveMove`) and the canonical re-key
 *   (`rekeyChatLinksWithin`), never anything a computer reports (Security,
 *   C11-3 note 2).
 *
 * A direct chat never ends (a declared difference): a stop, a pause and the
 * deadline still end its background work.
 *
 * @module startup/agent-tool-reach/chat-ended
 */
import {
  and,
  chatLinks,
  eq,
  inArray,
  roomMembers,
  rooms,
  roomSessions,
  sessionMetadata,
  type Db,
} from '@dorkos/db';
import { primaryOf } from '../../services/session/resolution/session-key-registry.js';
import { chatKeyOf } from '../../services/session/turn-port/index.js';

/** The `launch_origin` of a chat a room started. */
const ROOM_ORIGIN = 'room';

/**
 * Whether a run's chat has ended. A read that fails throws, and the caller
 * refuses the call.
 *
 * @param db - The machine store.
 * @param chatId - The chat, by any id it answers to.
 */
export function chatHasEnded(db: Db, chatId: string): boolean {
  const ids = [...new Set([chatId, chatKeyOf(chatId), primaryOf(chatId)])];
  const moved = db
    .select({ to: chatLinks.toSessionId })
    .from(chatLinks)
    .where(inArray(chatLinks.fromSessionId, ids))
    .get();
  if (moved) return true;
  const seats = db
    .select({ roomId: roomSessions.roomId, authorId: roomSessions.authorId })
    .from(roomSessions)
    .where(inArray(roomSessions.sessionId, ids))
    .all();
  if (seats.length === 0) {
    const born = db
      .select({ origin: sessionMetadata.launchOrigin })
      .from(sessionMetadata)
      .where(inArray(sessionMetadata.sessionId, ids))
      .all();
    return born.some((row) => row.origin === ROOM_ORIGIN);
  }
  return seats.some((seat) => {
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
    return member === undefined;
  });
}
