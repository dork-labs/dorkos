/**
 * Changing a room's canvas on the capability mount (DOR-4978), each once a hand route in
 * `routes/room-canvas.ts`, answering every caller what that route did:
 *
 * | Capability                     | Path                                               |
 * | ------------------------------ | -------------------------------------------------- |
 * | `rooms.open_canvas_document`   | `POST /api/rooms/{id}/canvas`                      |
 * | `rooms.change_canvas_document` | `PATCH /api/rooms/{id}/canvas/{documentId}`        |
 * | `rooms.close_canvas_document`  | `DELETE /api/rooms/{id}/canvas/{documentId}`       |
 * | `rooms.mark_canvas_editing`    | `POST /api/rooms/{id}/canvas/{documentId}/editing` |
 * | `rooms.mark_canvas_viewing`    | `POST /api/rooms/{id}/canvas/viewing`              |
 *
 * **The hand routes' order, kept.** A body is checked first (`http.roomCaller: 'after-input'`),
 * then who is calling, then membership (a non-member gets the `404 room_not_found` an unknown room
 * gets), then an archived room (`409 room_archived`), and only then is a document read. So a
 * change that asks for nothing still says nothing to somebody who isn't in the room.
 *
 * **Any member may change the canvas**, a person or an agent. Saying what you are looking at is a
 * person's, and works in an archived room too: looking at one is allowed, and nothing is written.
 *
 * **From the network** a signed-in person reaches them, as they reach every other change to a
 * room (`network: 'handler-rules'`, no rule of its own;
 * `http/hand-routes/network-reach.baseline.json`).
 *
 * @module services/rooms/doors/room-canvas-write-doors
 */
import { z } from 'zod';
import {
  CanvasDocumentSchema,
  CanvasEditingRequestSchema,
  CanvasEditingResponseSchema,
  CanvasViewingRequestSchema,
  OpenCanvasDocumentRequestSchema,
  UpdateCanvasDocumentRequestSchema,
} from '@dorkos/shared/room-schemas';
import type { RoomCallerFact } from '../../core/capabilities/context/room-caller.js';
import { defineCapability } from '../../core/capabilities/capability-definition.js';
import { canvasDocumentCard } from '../canvas/canvas-document-card.js';
import type { RoomService } from '../room-service.js';
import { RoomError } from '../room-errors.js';
import { requireRoomDeps } from '../service/room-capability-answers.js';
import { roomCallerOf } from './room-door-caller.js';

/** What every one shares: no permission area, and reached from the network as before. */
const CANVAS_WRITE = {
  tier: 'act',
  area: null,
  areaNote: 'a room the caller is in; the room asks for membership itself',
  network: 'handler-rules',
} as const;

/**
 * What an agent is told when it says which document it is looking at. A face on a tab means "this
 * member's turn really read this document"; the server puts an agent's there itself, from
 * `read_canvas` under a live turn.
 */
const VIEWING_IS_A_PERSONS =
  'can say what they are looking at. An agent’s face appears on a document because its turn read ' +
  'that document, not because it said so.';

const RoomIdField = z.string().min(1).describe('The room, by its id.');
const DocumentIdField = z
  .string()
  .min(1)
  .describe('The document on that room’s canvas, by its id.');

const BAD_BODY = { description: 'The body is not a valid request (`invalid_request`).' };
const NO_ROOM = {
  description: 'No such room, or the caller is not a member of it (`room_not_found`).',
};
const NO_DOCUMENT = {
  description:
    'No such room, or the caller is not a member of it (`room_not_found`); or no such document on this room’s canvas (`not_found`).',
};

/**
 * Refuse anybody who may not change this room's canvas, before a single document is read.
 *
 * @param rooms - The room service.
 * @param roomId - The room.
 * @param caller - The room routes' own caller.
 * @returns The caller's author id.
 * @throws {RoomError} `ROOM_NOT_FOUND` for a stranger, `ROOM_ARCHIVED` in a room put away.
 */
function requireCanvasWriter(rooms: RoomService, roomId: string, caller: RoomCallerFact): string {
  const room = rooms.requireMembership(roomId, caller.viewer());
  if (room.archived) throw new RoomError('ROOM_ARCHIVED', 'This room is archived');
  return caller.author.id;
}

/** `rooms.open_canvas_document`: put something on the canvas as the caller. */
const openDoor = defineCapability({
  ...CANVAS_WRITE,
  ...canvasDocumentCard,
  id: 'rooms.open_canvas_document',
  title: "Put something on a room's canvas",
  description:
    'Opens a document as YOU: the author is resolved from the request and never sent. Content with a natural identity (a file path, a URL) DEDUPES: opening something that is already on the table refreshes that document rather than adding a second tab beside it, which is what makes the canvas a table rather than a pile. `json` and `widget` have no such identity, so every open of one is a fresh document. Past twelve unpinned documents the least recently active is dropped to make room, and every viewer is told. Refused on an archived room.',
  input: OpenCanvasDocumentRequestSchema.extend({ roomId: RoomIdField }),
  output: CanvasDocumentSchema,
  surfaces: {
    http: {
      method: 'post',
      path: '/api/rooms/{id}/canvas',
      params: { id: 'roomId' },
      success: 201,
      roomCaller: 'after-input',
    },
  },
  httpErrors: {
    400: BAD_BODY,
    404: NO_ROOM,
    409: {
      description:
        'The room is archived, or somebody else is editing the document this would have refreshed.',
    },
  },
  invoke: async (deps, { roomId, content, pinned, channel }, context) => {
    const rooms = requireRoomDeps(deps);
    const callerId = requireCanvasWriter(
      rooms,
      roomId,
      roomCallerOf(context, 'rooms.open_canvas_document')
    );
    return rooms.canvas.open(roomId, callerId, content, {
      ...(pinned !== undefined ? { pinned } : {}),
      ...(channel ? { channel } : {}),
    });
  },
});

/** `rooms.change_canvas_document`: a document's content, its pin, its place in the order. */
const changeDoor = defineCapability({
  ...CANVAS_WRITE,
  ...canvasDocumentCard,
  id: 'rooms.change_canvas_document',
  title: 'Change one document on a room’s canvas',
  description:
    "Three independent changes, any of which may be omitted: replace what the document shows, pin or unpin it, and move it to the front of the list. **`activate` changes the ORDER and nobody's open tab.** A shared canvas that yanked everyone's view when somebody clicked would be the pixel version of interrupting, so ordering on the server is not a remote-control verb. Refused on an archived room, and refused while another member is editing the document.",
  input: UpdateCanvasDocumentRequestSchema.extend({
    roomId: RoomIdField,
    documentId: DocumentIdField,
  }),
  output: CanvasDocumentSchema,
  surfaces: {
    http: {
      method: 'patch',
      path: '/api/rooms/{id}/canvas/{documentId}',
      params: { id: 'roomId' },
      roomCaller: 'after-input',
    },
  },
  httpErrors: {
    400: BAD_BODY,
    404: NO_DOCUMENT,
    409: { description: 'The room is archived, or somebody else is editing this document.' },
  },
  invoke: async (deps, { roomId, documentId, content, pinned, activate }, context) => {
    const rooms = requireRoomDeps(deps);
    // Before anything is read: a body of `{}` asks for nothing, and still needs the room.
    const callerId = requireCanvasWriter(
      rooms,
      roomId,
      roomCallerOf(context, 'rooms.change_canvas_document')
    );
    let document = rooms.canvas.get(roomId, documentId);
    if (content !== undefined) {
      document = rooms.canvas.update(roomId, callerId, documentId, content);
    }
    if (pinned !== undefined) document = rooms.canvas.pin(roomId, callerId, documentId, pinned);
    if (activate === true) document = rooms.canvas.activate(roomId, callerId, documentId);
    if (!document) {
      // Reached only when the body asked for nothing AND the document is gone; the service
      // raises this for every other way, so the two answers agree.
      throw new RoomError('CANVAS_DOCUMENT_NOT_FOUND', 'No such document on this room’s canvas');
    }
    return document;
  },
});

/** `rooms.close_canvas_document`: take a document off the table, for everybody. */
const closeDoor = defineCapability({
  ...CANVAS_WRITE,
  id: 'rooms.close_canvas_document',
  title: 'Take a document off a room’s canvas',
  description:
    'The row is deleted rather than marked closed, and every viewer is told to drop it. Nothing needs a tombstone: a viewer that reconnects hydrates the whole table from the room snapshot, so a close it missed corrects itself. Refused on an archived room.',
  input: z.object({ roomId: RoomIdField, documentId: DocumentIdField }),
  output: z.unknown(),
  surfaces: {
    http: {
      method: 'delete',
      path: '/api/rooms/{id}/canvas/{documentId}',
      params: { id: 'roomId' },
      success: 204,
      roomCaller: true,
    },
  },
  httpErrors: {
    404: NO_DOCUMENT,
    409: { description: 'The room is archived, or a file on it has not been saved yet.' },
  },
  invoke: async (deps, { roomId, documentId }, context) => {
    const rooms = requireRoomDeps(deps);
    const callerId = requireCanvasWriter(
      rooms,
      roomId,
      roomCallerOf(context, 'rooms.close_canvas_document')
    );
    rooms.canvas.close(roomId, callerId, documentId);
  },
});

/** `rooms.mark_canvas_editing`: hold a document while the caller edits it, or let it go. */
const editingDoor = defineCapability({
  ...CANVAS_WRITE,
  id: 'rooms.mark_canvas_editing',
  title: 'Say you are editing a canvas document, or that you have stopped',
  description:
    'While you hold this, an agent\'s change to the same document is HELD rather than applied, and the agent is told it was held instead of being told it succeeded. Refresh it about every fifteen seconds while an editor is focused; it lapses on its own about forty-five seconds after the last refresh, so a browser that crashed mid-edit cannot leave a document nobody can touch. Send `{"editing": false}` on save, on close, and when you look away without changing anything.',
  input: CanvasEditingRequestSchema.extend({ roomId: RoomIdField, documentId: DocumentIdField }),
  output: CanvasEditingResponseSchema,
  surfaces: {
    http: {
      method: 'post',
      path: '/api/rooms/{id}/canvas/{documentId}/editing',
      params: { id: 'roomId' },
      roomCaller: 'after-input',
    },
  },
  httpErrors: {
    400: BAD_BODY,
    404: NO_DOCUMENT,
    409: { description: 'The room is archived, or somebody else already holds this lock.' },
  },
  invoke: async (deps, { roomId, documentId, editing }, context) => {
    const rooms = requireRoomDeps(deps);
    const callerId = requireCanvasWriter(
      rooms,
      roomId,
      roomCallerOf(context, 'rooms.mark_canvas_editing')
    );
    return rooms.canvas.heartbeat(roomId, callerId, documentId, editing);
  },
});

/** `rooms.mark_canvas_viewing`: which document a person is looking at, or none. */
const viewingDoor = defineCapability({
  ...CANVAS_WRITE,
  id: 'rooms.mark_canvas_viewing',
  title: 'Say which canvas document you are looking at',
  areaNote: 'a person’s own view of a room; an agent is refused',
  description:
    'Puts a small face on that document’s tab for everybody else looking at this room, and takes it off again when you send `{"documentId": null}`. **Nothing is written down.** The whole effect is one live-only frame on the room’s stream, so a reader who connects afterwards never learns it and a reconnect forgets it: a face left on a document somebody walked away from ten minutes ago would be worse than no face. Send it when the document you are looking at changes, and once with `null` on the way out. It answers for an archived room, because looking at one is allowed.',
  input: CanvasViewingRequestSchema.extend({ roomId: RoomIdField }),
  output: z.unknown(),
  surfaces: {
    http: {
      method: 'post',
      path: '/api/rooms/{id}/canvas/viewing',
      params: { id: 'roomId' },
      success: 204,
      roomCaller: 'after-input',
    },
  },
  httpErrors: {
    400: BAD_BODY,
    403: { description: 'The caller is an agent (`person_only`).' },
    404: NO_DOCUMENT,
  },
  invoke: async (deps, { roomId, documentId }, context) => {
    const rooms = requireRoomDeps(deps);
    const caller = roomCallerOf(context, 'rooms.mark_canvas_viewing');
    // The room first: an agent trying room ids cannot tell 403 from 404.
    rooms.requireMembership(roomId, caller.viewer());
    rooms.requirePersonAuthor(caller.author.id, VIEWING_IS_A_PERSONS);
    rooms.canvas.setViewing(roomId, caller.author.id, documentId);
  },
});

/** The canvas writes, beside its reads (`room-canvas-read-doors.ts`). */
export const roomCanvasWriteDoors = [openDoor, changeDoor, closeDoor, editingDoor, viewingDoor];
