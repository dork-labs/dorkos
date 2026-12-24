/**
 * A room's shared canvas, read on the capability mount (DOR-4978): the list,
 * one document, and the two copies of the file behind a worktree diff. Each
 * was a hand route in `routes/room-canvas.ts` and answers every caller what
 * that route did. The diff's read moved to
 * `/api/rooms/{id}/canvas/documents/{documentId}/diff`: its old path,
 * `/canvas/{documentId}/diff`, would shadow the hand route
 * `GET /canvas/media/:file`, and the mount refuses to boot on a collision.
 *
 * **Membership is the gate**, asked before a single row is read
 * (`RoomService.requireMembership`), and it refuses a non-member with the same
 * `ROOM_NOT_FOUND` a room that does not exist gets. Reads answer for an
 * archived room on purpose. The diff is a person's: it hands back somebody
 * else's working copy, so an agent is refused 403 `PEOPLE_ONLY` after the
 * membership check, through `RoomService.requirePersonAuthor`, the predicate
 * the file save uses. All three take the room routes' own caller
 * (`http.roomCaller`).
 *
 * @module services/rooms/doors/room-canvas-read-doors
 */
import { z } from 'zod';
import {
  CanvasDocumentListResponseSchema,
  CanvasDocumentSchema,
} from '@dorkos/shared/room-schemas';
import { RoomCanvasDiffReviewSchema } from '@dorkos/shared/room-files';
import { defineCapability, ownRefusals } from '../../core/capabilities/capability-definition.js';
import type { RoomCallerFact } from '../../core/capabilities/context/room-caller.js';
import type { RoomService } from '../room-service.js';
import { getRoomFilesService, tryGetRoomRepoService } from '../index.js';
import { readCanvasDiffReview, REVIEWING_IS_A_PERSONS } from '../canvas/canvas-diff-review.js';
import { canvasDiffReviewDeps } from '../canvas/read-room-canvas.js';
import { requireRoomDeps } from '../service/room-capability-answers.js';
import { roomCallerOf } from './room-door-caller.js';

/** A canvas read's address: the room, and for two of them a document on its canvas. */
const roomId = z.string().describe('The room, by its id.');
const documentId = z.string().min(1).describe('The document on that room’s canvas, by its id.');

/**
 * Refuse a caller who may not read this room's canvas, before a row is read: a stranger
 * (`ROOM_NOT_FOUND`), and, for a person's read, an agent (`PEOPLE_ONLY`), after membership so
 * an agent probing room ids cannot tell 403 from 404.
 */
function requireCanvasRead(
  rooms: RoomService,
  id: string,
  caller: RoomCallerFact,
  personOnly?: string
): void {
  rooms.requireMembership(id, caller.viewer());
  if (personOnly !== undefined) rooms.requirePersonAuthor(caller.author.id, personOnly);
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
  defineCapability({
    id: 'rooms.read_canvas_diff',
    title: 'Read the two copies of the file behind a worktree diff',
    description:
      'The room’s own copy of the file and the member’s working copy, so the review can be drawn side by side. **Not the ordinary file API**: a working copy lives under the DorkOS data directory, which the raw file surfaces are confined out of, so this names a room and a document, and the tree and the path both come off that row. `base` is the empty string for a file this work adds. **People only, unlike every other room read**: a member agent is refused 403 `person_only`. Membership is asked first, so a caller who is not on the roster gets the same 404 an unknown room gets. Any member who is a person may read it; putting a reviewed file back is `PUT /api/rooms/{id}/canvas/{documentId}/diff`, and merging what they see is `POST /api/rooms/{id}/repo/merge`, the owner’s alone.',
    tier: 'observe',
    area: null,
    areaNote: 'reading',
    input: z.object({ roomId, documentId }),
    output: RoomCanvasDiffReviewSchema,
    surfaces: {
      http: {
        method: 'get',
        path: '/api/rooms/{id}/canvas/documents/{documentId}/diff',
        params: { id: 'roomId' },
        roomCaller: true,
      },
    },
    httpErrors: {
      400: {
        description:
          'The document is not a review of somebody’s working copy, or its tree or path is not one this room keeps (`invalid_request`).',
      },
      403: {
        description:
          'The caller is an agent; only people review somebody else’s working copy (`person_only`).',
      },
      404: {
        description:
          'No such room, or the caller is not a member of it (`room_not_found`); no such document on this room’s canvas (`not_found`); or the file is not in that working copy any more (`room_file_not_found`).',
      },
      409: { description: 'This room has no files of its own (`conflict`).' },
    },
    invoke: async (deps, input, context) => {
      const rooms = requireRoomDeps(deps);
      const caller = roomCallerOf(context, 'rooms.read_canvas_diff');
      requireCanvasRead(rooms, input.roomId, caller, REVIEWING_IS_A_PERSONS);
      const review = canvasDiffReviewDeps({
        rooms,
        files: getRoomFilesService,
        worktreesPath: (id) => tryGetRoomRepoService()?.worktreesPathFor(id) ?? null,
      });
      return readCanvasDiffReview(review, input.roomId, input.documentId);
    },
  }),
];
