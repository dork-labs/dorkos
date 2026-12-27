/**
 * Opening a canvas document's discussion on the capability mount (DOR-4978):
 * `rooms.discuss_canvas_document` at `POST /api/rooms/{id}/canvas/{documentId}/thread`, once a
 * hand route in `routes/room-canvas.ts`.
 *
 * **Idempotent.** The first call posts one system entry naming the document and answers `201`;
 * every call after that hands back the discussion that is already there, posts nothing and
 * answers `200`.
 *
 * **It wakes nobody.** The entry addresses no one and is never dispatched, exactly as the line a
 * canvas change writes (ADR `260911-200302`), so opening a discussion starts no turn.
 *
 * **Who may: any member**, a person or an agent, through the room routes' own caller
 * (`http.roomCaller`). A non-member gets the `404 room_not_found` an unknown room gets, before an
 * archived room answers `409 room_archived`. A signed-in person on another device reaches it, as
 * they reach every other change to a room's canvas (`network: 'handler-rules'`, no rule of its
 * own; `http/hand-routes/network-reach.baseline.json`).
 *
 * @module services/rooms/doors/room-canvas-thread-door
 */
import { z } from 'zod';
import { CanvasThreadResponseSchema } from '@dorkos/shared/room-schemas';
import { defineCapability } from '../../core/capabilities/capability-definition.js';
import { requireRoomDeps } from '../service/room-capability-answers.js';
import { RoomError } from '../room-errors.js';
import { roomCallerOf } from './room-door-caller.js';

/** `rooms.discuss_canvas_document`: open a canvas document's discussion, or re-open it. */
export const roomCanvasThreadDoor = defineCapability({
  id: 'rooms.discuss_canvas_document',
  title: 'Open a canvas document’s discussion',
  description:
    'The first call posts one message from the room naming the document, records which message heads the discussion and answers `201`; every call after that hands back the discussion that is already there, posts nothing and answers `200`. So two people pressing "Discuss" at the same moment, or the same person pressing it next week on another device, all end up in the same discussion. It wakes nobody: the message addresses no one and starts no agent’s turn. Replies are ordinary thread replies.',
  tier: 'act',
  area: null,
  areaNote: 'a room the caller is in; the room asks for membership itself',
  network: 'handler-rules',
  input: z.object({
    roomId: z.string().describe('The room, by its id.'),
    documentId: z.string().describe('The document on that room’s canvas, by its id.'),
  }),
  output: CanvasThreadResponseSchema,
  surfaces: {
    http: {
      method: 'post',
      path: '/api/rooms/{id}/canvas/{documentId}/thread',
      params: { id: 'roomId' },
      success: 201,
      successes: [200],
      roomCaller: true,
    },
  },
  httpErrors: {
    404: {
      description:
        'No such room, or the caller is not a member of it (`room_not_found`); or no such document on this room’s canvas (`not_found`).',
    },
    409: { description: 'The room is archived (`room_archived`).' },
  },
  invoke: async (deps, { roomId, documentId }, context) => {
    const rooms = requireRoomDeps(deps);
    const caller = roomCallerOf(context, 'rooms.discuss_canvas_document');
    const room = rooms.requireMembership(roomId, caller.viewer());
    if (room.archived) throw new RoomError('ROOM_ARCHIVED', 'This room is archived');
    const thread = rooms.canvas.discuss(roomId, caller.author.id, documentId);
    if (!thread.created) context.httpAnswer?.status(200);
    return thread;
  },
});
