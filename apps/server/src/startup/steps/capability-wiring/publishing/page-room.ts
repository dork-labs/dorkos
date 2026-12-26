/**
 * Which room a published page counts for: the channel the publishing chat is a
 * seat of, or the one behind the chats that started it, so a page published
 * from a side chat counts for the room the work came from (DOR-5777).
 *
 * It reads only what the server recorded: the rooms' seats and who started
 * each chat (`session_started_by`). Nothing is guessed: a chain that ends
 * without a seat, or at anything but a channel, has no room.
 *
 * @module startup/steps/capability-wiring/publishing/page-room
 */
import { reportStartedAtFromStore } from '../../../../services/conversations/chat-messages/report-back/report-target.js';
import type { SessionStartedByStore } from '../../../../services/conversations/chat-origin/session-started-by-store.js';
import { spinOffPredatesMove } from '../../../../services/rooms/handoff/outbox/report-seat-scope.js';
import type { WireRoomsResult } from '../../rooms.js';

/** Most chats the walk steps up through, moves to another account included. */
const MAX_STEPS = 10;

/** What the page's room is read from. */
export interface PageRoomReads {
  /** This computer's rooms and their seats. */
  readonly rooms: Pick<WireRoomsResult['roomStore'], 'getRoom' | 'sessionLedger'>;
  /** Who started each chat, read per call; absent before boot wires it. */
  readonly starts: () => Pick<SessionStartedByStore, 'get'> | undefined;
}

/** The page deps' two room lookups. */
export interface PageRooms {
  /** The id of the channel a chat's page counts for; `undefined` for none. */
  readonly pageRoomIdOf: (chatId: string, savedAt?: string) => string | undefined;
  /** A channel by its id, with the name a person calls it; `undefined` for none. */
  readonly channelNamed: (roomId: string) => { roomId: string; name: string } | undefined;
}

/**
 * Build the page deps' room lookups.
 *
 * @param reads - The rooms and the chat starts.
 */
export function pageRoomsFor(reads: PageRoomReads): PageRooms {
  /** The room when it is a channel: a DM, or a kind this build does not know, is none. */
  function channel(roomId: string) {
    const room = reads.rooms.getRoom(roomId);
    return room?.kind === 'channel' ? room : undefined;
  }

  function pageRoomIdOf(chatId: string, savedAt?: string): string | undefined {
    const { sessionLedger } = reads.rooms;
    const own = sessionLedger.bindingForSession(chatId);
    if (own) return channel(own.roomId)?.id;
    // A version saved earlier counts for the seat its chat held then: the rule for the chats
    // further up, by the version's own time. An unreadable time is never taken for an early one.
    // The seat it holds now is asked first, above: a move that was undone leaves its row behind.
    const ownMoved = savedAt === undefined ? undefined : sessionLedger.seatMovedFrom(chatId);
    if (savedAt !== undefined && ownMoved) {
      const at = Date.parse(savedAt);
      return spinOffPredatesMove(Number.isNaN(at) ? null : at, ownMoved.movedAt)
        ? channel(ownMoved.roomId)?.id
        : undefined;
    }

    const starts = reads.starts();
    const seen = new Set([chatId]);
    let child = chatId;
    for (let step = 0; step < MAX_STEPS; step += 1) {
      // A move to another account is a row here too, so it is a step like any other.
      const start = starts?.get(child);
      const parent = start?.kind === 'chat' ? start.startedBySessionId : null;
      if (!parent || seen.has(parent)) return undefined;
      seen.add(parent);

      const seat = sessionLedger.bindingForSession(parent);
      if (seat) return channel(seat.roomId)?.id;
      const moved = sessionLedger.seatMovedFrom(parent);
      if (moved) {
        // The chat a seat moved off speaks for the room only through what it started by then
        // (DOR-3753), by the child's first start and not an account move's copy of it.
        const startedAt = reportStartedAtFromStore(starts, child);
        return spinOffPredatesMove(startedAt, moved.movedAt)
          ? channel(moved.roomId)?.id
          : undefined;
      }
      child = parent;
    }
    return undefined;
  }

  return {
    pageRoomIdOf,
    channelNamed: (roomId) => {
      const room = channel(roomId);
      return room && { roomId: room.id, name: room.slug ? `#${room.slug}` : room.title };
    },
  };
}
