/**
 * Keeping an agent's seat on the chat its turn runs in, for a room's turn and a side turn alike.
 *
 * Asked twice per turn. When admission carried the turn on in a new chat (DOR-5190), at the
 * hand-over: what that chat starts while the turn still runs already reports to the seat
 * (DOR-5677). And once the turn is back, for every other new id, and for a move the first ask
 * could not write.
 *
 * @module server/services/rooms/room-trigger/turn-seat
 */
import type { Room, RoomEntry } from '@dorkos/shared/room-schemas';
import { logger } from '../../../lib/logger.js';
import type { RoomTriggerDispatcher } from '../room-trigger.js';
import type { RoomTurnResult } from '../room-turn-port.js';
import { announceContinued } from './reseat.js';

/** A seat that moved with its turn: whose it is, and the chats it left and took. */
export interface FollowedSeat {
  roomId: string;
  authorId: string;
  fromSessionId: string;
  toSessionId: string;
  /** Set when the seat moved because its agent is on another computer now. */
  agentMoved?: true;
}

/** Who is told when a seat follows its turn, per dispatcher. */
const seatFollowers = new WeakMap<RoomTriggerDispatcher, Set<(seat: FollowedSeat) => void>>();

/**
 * Tell `follow` each time a seat moves with its turn, in the same step as the move, so work that
 * waits on the seat keeps its hold on it.
 *
 * @param triggers - The dispatcher whose turns move seats.
 * @param follow - Told the seat; must not throw.
 * @returns A function that stops telling it.
 */
export function onSeatFollowed(
  triggers: RoomTriggerDispatcher,
  follow: (seat: FollowedSeat) => void
): () => void {
  const followers = seatFollowers.get(triggers) ?? new Set();
  seatFollowers.set(triggers, followers.add(follow));
  return () => void followers.delete(follow);
}

/**
 * Say that a seat moved to another chat.
 *
 * @param self - The dispatcher.
 * @param seat - The seat, and the chats it left and took.
 */
export function tellSeatFollowers(self: RoomTriggerDispatcher, seat: FollowedSeat): void {
  for (const follow of seatFollowers.get(self) ?? []) follow(seat);
}

/** The turn whose seat follows its chat. */
export interface SeatedTurn {
  room: Room;
  /** The message the turn answers, or `null` for a side turn, which answers none. */
  entry: RoomEntry | null;
  agent: { authorId: string; displayName: string };
  /** The chat the seat was on when the turn was handed over. */
  fromSessionId: string | null;
}

/**
 * Move the seat to the chat the turn ran in, and say and record an account move, once.
 *
 * Only while the agent still holds the seat the turn started from: one that left the room
 * meanwhile, or came back to a new seat, keeps what it has now, and no move is recorded for a seat
 * that is gone. A seat this already moved is not on the old chat any more, so asking again is
 * nothing.
 *
 * @param self - The dispatcher.
 * @param turn - The turn.
 * @param ran - The chat it ran in, and where its work came from when admission moved it.
 */
export function followTurnChat(
  self: RoomTriggerDispatcher,
  turn: SeatedTurn,
  ran: Pick<RoomTurnResult, 'sessionId' | 'continued'>
): void {
  const { room, entry, agent, fromSessionId } = turn;
  if (ran.sessionId === fromSessionId) return;
  const { store } = self.deps;
  if (fromSessionId !== null) {
    const held = store.sessionLedger.bindingForSession(fromSessionId);
    if (held?.roomId !== room.id || held.authorId !== agent.authorId) return;
  }
  const moved = store.rebindRoomSession(room.id, agent.authorId, ran.sessionId);
  // The record first: nothing the seat's followers do may cost it.
  if (moved && ran.continued) announceContinued(self, room, entry, agent, ran.continued);
  if (moved && fromSessionId !== null) {
    tellSeatFollowers(self, {
      roomId: room.id,
      authorId: agent.authorId,
      fromSessionId,
      toSessionId: ran.sessionId,
    });
  }
}

/**
 * The runtime named the chat a live turn runs in: the claim keeps it, and a turn admission carried
 * on in a new chat takes its seat there now. Never throws: the turn is running, and a throw here
 * would read as one that never started. {@link followTurnChat} is asked again when it is back.
 *
 * @param self - The dispatcher.
 * @param turn - The turn.
 * @param sessionId - The chat it runs in.
 * @param continued - Where its work came from, when admission moved it.
 */
export function noteTurnChat(
  self: RoomTriggerDispatcher,
  turn: SeatedTurn,
  sessionId: string,
  continued: RoomTurnResult['continued']
): void {
  self.noteSessionBound(turn.room.id, turn.agent.authorId, sessionId);
  if (!continued) return;
  try {
    followTurnChat(self, turn, { sessionId, continued });
  } catch (err) {
    logger.warn('[rooms] could not move a seat to its turn’s new chat yet', {
      roomId: turn.room.id,
      authorId: turn.agent.authorId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
