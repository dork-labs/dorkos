/**
 * A room hand-off keeps its room chat when that chat's turn goes on in a new one (DOR-5677).
 *
 * @module server/services/rooms/handoff/handoff-seat-follow
 */
import { logError, logger } from '../../../lib/logger.js';
import { onSeatFollowed } from '../room-trigger/turn-seat.js';
import type { RoomCore } from '../service/room-core.js';
import type { RoomHandoff } from './handoff-presentation.js';
import type { SeatMessagePending } from './seat-message-types.js';

/**
 * When a seat moves with its turn, move the hand-offs that hold it, running or waiting, too.
 *
 * Only a hand-off that held the chat the seat left follows. Whether the agent is still the member
 * the draft was sent to is asked where it always was, each time the hand-off acts.
 *
 * @param core - The room service's shared state.
 * @param owned - The hand-offs this process holds, by id; read at each move.
 */
export function followSeats(
  core: Pick<RoomCore, 'store' | 'triggers'>,
  owned: ReadonlyMap<string, RoomHandoff>
): void {
  // A chat is renamed as it starts, so both sides are compared by the id they have now.
  const nowOf = (sessionId: string): string =>
    core.store.sessionLedger.successorFor(sessionId) ?? sessionId;
  onSeatFollowed(core.triggers, (seat) => {
    const left = nowOf(seat.fromSessionId);
    for (const handoff of owned.values()) {
      if (handoff.roomId !== seat.roomId || handoff.authorId !== seat.authorId) continue;
      if (nowOf(handoff.ownedSeatSessionId) === left) handoff.ownedSeatSessionId = seat.toSessionId;
    }
  });
}

/**
 * When an agent moved to another computer and its seat took a new chat, move the private messages
 * that wait on that seat, or run in it, too (W20). Whether the agent is still the member they were
 * sent to is asked where it always was.
 *
 * @param core - The room service's shared state.
 * @param held - The messages this process holds; read at each move.
 * @param readdress - Saves the chat a message goes to now.
 * @returns A function that stops following.
 */
export function followSeatMessages(
  core: Pick<RoomCore, 'triggers'>,
  held: () => Iterable<SeatMessagePending>,
  readdress: (messageId: string, toSessionId: string) => unknown
): () => void {
  return onSeatFollowed(core.triggers, (seat) => {
    if (!seat.agentMoved) return;
    for (const item of held()) {
      const { target } = item;
      if (target.roomId !== seat.roomId || target.authorId !== seat.authorId) continue;
      if (![target.sessionId, target.canonicalSessionId].includes(seat.fromSessionId)) continue;
      item.target = {
        ...target,
        sessionId: seat.toSessionId,
        canonicalSessionId: seat.toSessionId,
      };
      try {
        readdress(item.row.id, seat.toSessionId);
      } catch (err) {
        logger.warn('[seat-messages] a message kept its old address', logError(err));
      }
    }
  });
}
