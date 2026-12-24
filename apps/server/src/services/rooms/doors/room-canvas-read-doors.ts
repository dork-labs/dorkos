/**
 * A room's shared canvas, read on the capability mount (DOR-4978): the list
 * and one document. Each was a hand route in `routes/room-canvas.ts` and
 * answers every caller what that route did. The worktree diff's two copies stay
 * a hand route there (its path would shadow `GET /canvas/media/:file`).
 *
 * **Membership is the gate**, asked before a single row is read
 * (`RoomService.requireMembership`), and it refuses a non-member with the same
 * `ROOM_NOT_FOUND` a room that does not exist gets. Reads answer for an
 * archived room on purpose. Both take the room routes' own caller
 * (`http.roomCaller`).
 *
 * @module services/rooms/doors/room-canvas-read-doors
 */
import { z } from 'zod';
import {
  CanvasDocumentListResponseSchema,
  CanvasDocumentSchema,
} from '@dorkos/shared/room-schemas';
import { defineCapability, ownRefusals } from '../../core/capabilities/capability-definition.js';
import type { RoomCallerFact } from '../../core/capabilities/context/room-caller.js';
import type { RoomService } from '../room-service.js';
import { requireRoomDeps } from '../service/room-capability-answers.js';
import { roomCallerOf } from './room-door-caller.js';

/** A canvas read's address: the room, and for one of them a document on its canvas. */
const roomId = z.string().describe('The room, by its id.');
const documentId = z.string().min(1).describe('The document on that room’s canvas, by its id.');

/**
 * Refuse a caller who may not read this room's canvas, before a row is read: a stranger gets
 * `ROOM_NOT_FOUND`, the answer a room that does not exist gets.
 */
function requireCanvasRead(rooms: RoomService, id: string, caller: RoomCallerFact): void {
  rooms.requireMembership(id, caller.viewer());
}

/** GET /api/rooms/{id}/canvas/{documentId}'s own refusal, word for word. */
const documentRefusals = ownRefusals({
  DOCUMENT_NOT_FOUND: {
    status: 404,
    code: 'not_found',
    detail: 'No such document on this room’s canvas.',
    when: 'no such document on the room’s canvas, or one from another room',
  },
});

/** The canvas reads, composed beside the rooms domain wherever it is. */
export const roomCanvasReadDoors = [
  defineCapability({
    id: 'rooms.list_canvas',
    title: "Read everything on a room's shared canvas",
    description:
      "The room's own table: the documents its members, people and agents alike, have put in front of each other. Pinned first, then most recently active. Content travels with each document; a file's contents do not, and each viewer reads them through the file route it already uses. **The stream is how an app stays current, not this read**: a cold `GET /api/rooms/{id}/events` carries the whole table in its snapshot and every later change arrives as a `canvas` frame. It still answers for an archived room: reads always do; it is writes that stop.",
    tier: 'observe',
    area: null,
    areaNote: 'reading',
    input: z.object({ roomId }),
    output: CanvasDocumentListResponseSchema,
    surfaces: {
      http: {
        method: 'get',
        path: '/api/rooms/{id}/canvas',
        params: { id: 'roomId' },
        roomCaller: true,
      },
    },
    httpErrors: {
      404: { description: '`room_not_found`: no such room, or the caller may not see it.' },
    },
    invoke: async (deps, input, context) => {
      const rooms = requireRoomDeps(deps);
      requireCanvasRead(rooms, input.roomId, roomCallerOf(context, 'rooms.list_canvas'));
      return { documents: rooms.canvas.list(input.roomId) };
    },
  }),
  defineCapability({
    id: 'rooms.read_canvas_document',
    title: 'Read one document on a room’s canvas',
    description:
      'One row, content included. A document id from another room answers exactly as one that never existed, so an id is never a way to read across rooms.',
    tier: 'observe',
    area: null,
    areaNote: 'reading',
    input: z.object({ roomId, documentId }),
    output: CanvasDocumentSchema,
    surfaces: {
      http: {
        method: 'get',
        path: '/api/rooms/{id}/canvas/{documentId}',
        params: { id: 'roomId' },
        roomCaller: true,
      },
    },
    httpErrors: documentRefusals.httpErrors,
    invoke: async (deps, input, context) => {
      const rooms = requireRoomDeps(deps);
      requireCanvasRead(rooms, input.roomId, roomCallerOf(context, 'rooms.read_canvas_document'));
      const document = rooms.canvas.get(input.roomId, input.documentId);
      if (!document) throw documentRefusals.refuse('DOCUMENT_NOT_FOUND');
      return document;
    },
  }),
];
