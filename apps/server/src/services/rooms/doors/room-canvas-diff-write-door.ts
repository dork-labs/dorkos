/**
 * Putting a reviewed file back in a member's working copy, on the capability mount (DOR-4978):
 * `rooms.update_canvas_diff` at `PUT /api/rooms/{id}/canvas/documents/{documentId}/diff`, beside
 * the review's read (`rooms.read_canvas_diff`) on the same address. It was the hand route
 * `PUT /api/rooms/{id}/canvas/{documentId}/diff` in `routes/room-canvas.ts` and answers every
 * caller what that route did.
 *
 * **The hand route's order, kept.** The body is checked first (`roomCaller: 'after-input'`), as the
 * hand route parsed it before it asked who was calling. Then membership (a non-member gets the
 * `404 room_not_found` an unknown room gets), then an archived room (`409 room_archived`), then
 * the person check: an agent is refused `403 person_only` after the room check, through
 * `RoomService.requirePersonAuthor`, the predicate the file save uses. Any member who is a person
 * may write it; only the owner may merge.
 *
 * **Never from the network**, as before: the central network list refuses a write to this path
 * before routing (`file-writes` in `services/core/auth/sessions/network-level.ts`), because it
 * changes a file on this computer, and the capability declares no network mode of its own
 * (`http/hand-routes/network-reach.baseline.json`, a `list` row).
 *
 * **Audit:** each call leaves one row naming the actor, the room and the document, a refused call
 * too, through the room controls' writer (`deps.roomControlAudit`). Never the file's content.
 *
 * @module services/rooms/doors/room-canvas-diff-write-door
 */
import { z } from 'zod';
import {
  RoomCanvasDiffWriteRequestSchema,
  RoomCanvasDiffWriteResultSchema,
} from '@dorkos/shared/room-files';
import { defineCapability } from '../../core/capabilities/capability-definition.js';
import { getRoomFilesService, tryGetRoomRepoService } from '../index.js';
import { REVIEWING_IS_A_PERSONS, writeCanvasDiffReview } from '../canvas/canvas-diff-review.js';
import { canvasDiffReviewDeps } from '../canvas/read-room-canvas.js';
import { recordedRoomWrite } from '../manage/room-control-capabilities.js';
import { requireRoomDeps } from '../service/room-capability-answers.js';
import { RoomError } from '../room-errors.js';
import { roomCallerOf } from './room-door-caller.js';

/** The review's address, and the whole file as the review leaves it. */
const DiffWriteInput = z
  .object({
    roomId: z.string().describe('The room, by its id.'),
    documentId: z.string().min(1).describe('The review on that room’s canvas, by its id.'),
  })
  .extend(RoomCanvasDiffWriteRequestSchema.shape);

/** `rooms.update_canvas_diff`: put a reviewed file back in the member's working copy. */
export const roomCanvasDiffWriteDoor = defineCapability({
  id: 'rooms.update_canvas_diff',
  title: 'Put a reviewed file back in the member’s working copy',
  description:
    'How turning a hunk down lands: the whole file, conditional on the hash the diff was computed against. A file the agent changed in between answers `ok: false` carrying what it holds now — a conflict is control flow, and the screen recomputes rather than clobbering work that carried on. **People only** (403 `person_only`), on the same instrument `PUT /:id/files/content` uses: this writes into a colleague’s checkout, and an agent doing that leaves that colleague dirty — the state their own merge then refuses. Membership is asked first, so a non-member still gets 404. Any member who is a person may send a hunk back; only the owner may merge. Archived rooms refuse it 409, like every other canvas write. Reading the two copies is `GET` on this same path.',
  tier: 'act',
  area: null,
  areaNote: 'a person’s own room; the room refuses an agent itself',
  input: DiffWriteInput,
  output: RoomCanvasDiffWriteResultSchema,
  surfaces: {
    http: {
      method: 'put',
      path: '/api/rooms/{id}/canvas/documents/{documentId}/diff',
      params: { id: 'roomId' },
      roomCaller: 'after-input',
    },
  },
  httpErrors: {
    400: {
      description:
        'The body is not a valid request, or the document is not a review of a working copy this room keeps (`invalid_request`).',
    },
    403: {
      description:
        'The caller is an agent; only people review somebody else’s working copy (`person_only`).',
    },
    404: {
      description:
        'No such room, or the caller is not a member of it (`room_not_found`); no such document on this room’s canvas (`not_found`); or the file is not in that working copy any more (`room_file_not_found`).',
    },
    409: {
      description:
        'The room is archived (`room_archived`), or it has no files of its own (`conflict`).',
    },
  },
  invoke: async (deps, input, context) => {
    const rooms = requireRoomDeps(deps);
    const caller = roomCallerOf(context, 'rooms.update_canvas_diff');
    return recordedRoomWrite(
      deps.roomControlAudit,
      {
        action: 'rooms.canvas_diff_written',
        operation: 'modify',
        roomId: input.roomId,
        documentId: input.documentId,
        summary: 'Put a reviewed file back in a member’s working copy',
      },
      async () => {
        const room = rooms.requireMembership(input.roomId, caller.viewer());
        if (room.archived) throw new RoomError('ROOM_ARCHIVED', 'This room is archived');
        // After the room check: an agent probing room ids cannot tell 403 from 404.
        rooms.requirePersonAuthor(caller.author.id, REVIEWING_IS_A_PERSONS);
        const review = canvasDiffReviewDeps({
          rooms,
          files: getRoomFilesService,
          worktreesPath: (id) => tryGetRoomRepoService()?.worktreesPathFor(id) ?? null,
        });
        return writeCanvasDiffReview(review, input.roomId, input.documentId, {
          content: input.content,
          expectedHash: input.expectedHash,
        });
      }
    );
  },
});
