/**
 * Read state (team-room-home spec §D4) — where a person left off in every kind
 * of thread they read. Moving a cursor and reading one back are the
 * capabilities `read-cursors.advance` and `read-cursors.get` on the mount
 * (`services/identity/doors/read-state-capability.ts`, DOR-4978), on the
 * caller's room author; what is left here is what they reach through.
 *
 * A read cursor is not a room concept: the same table answers for rooms, agent
 * sessions and the inbox, so it is its own path rather than one under
 * `/api/rooms`.
 *
 * **The cursor is always the caller's**, and only people have read state:
 * `read_cursors` is the user-side store by contract (ADR 260808-140956); what
 * an AGENT has been shown is `room_members.last_read_seq`, written by the
 * ambient participation loop.
 *
 * @module routes/read-cursors
 */
import { getReadCursorService } from '../services/core/read-cursor-service.js';
import { getRoomService, getWelcomeBackGreeter } from '../services/rooms/index.js';
import type { ReadStateDoorDeps } from '../services/identity/doors/read-state-capability.js';

/**
 * What `read-cursors.get` and `read-cursors.advance` read and write through: the
 * read-cursor store, the room service's own cursor write, and the welcome-back
 * greeter, each read at call time. Boot hands it to the mount
 * (`startup/steps/capabilities.ts`), and so does a route test.
 */
export const readStateDoorDeps: ReadStateDoorDeps = {
  cursors: {
    get: (userId, kind, threadId) => getReadCursorService().get(userId, kind, threadId),
    advance: (userId, kind, threadId, seq) =>
      getReadCursorService().advance(userId, kind, threadId, seq),
  },
  setRoomCursor: (roomId, viewer, seq) => {
    getRoomService().setReadCursor(roomId, viewer, seq);
  },
  personSeen: (authorId) => getWelcomeBackGreeter()?.personSeen(authorId),
};
