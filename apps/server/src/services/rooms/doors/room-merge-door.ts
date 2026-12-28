/**
 * Bringing an agent's work into a room's `main` from the app, on the capability mount (DOR-4978):
 * `rooms.merge_work` at `POST /api/rooms/{id}/repo/merge` (spec `project-rooms` §3.6), once a hand
 * route in `routes/room-files.ts`.
 *
 * It is the person's half of the `merge_to_room_main` tool (`rooms.merge`), over the same service
 * and so the same queue, the same refusals and the same one merge entry. It has an id of its own
 * because the two callers differ: the tool serves an agent's own chat, and spec §5 Q2 puts the
 * OWNER on the list of who may merge. The owner has no branch of their own, so they name one
 * (`worktree`), which is refused `operator_only` for anybody else.
 *
 * **Who may: the room routes' own caller** (`http.roomCaller`), resolved before the body is read,
 * as on the hand route. Every refusal is the merge service's own. `merge_in_flight` is the one
 * worth asking again after, so its `429` carries `Retry-After`: the wait the next caller would get
 * in the room's merge queue.
 *
 * **An agent's call is decided as `rooms.merge`** ({@link ROOM_MERGE_ACTION}), so its row on the
 * Permissions page covers this path and the tool alike. A person's call has no permission to read.
 *
 * **Never from the network**, as before: the central network list refuses a write under a room's
 * files before routing, and the capability declares no network mode.
 *
 * @module services/rooms/doors/room-merge-door
 */
import { z } from 'zod';
import { RoomMergeResultSchema } from '@dorkos/shared/room-repo';
import { MergeRoomRepoRequestSchema } from '@dorkos/shared/room-schemas';
import { defineCapability } from '../../core/capabilities/capability-definition.js';
import { getRoomMergeService } from '../index.js';
import { readRoomRepoConfig } from '../repo/index.js';
import { RoomError } from '../room-errors.js';
import { ROOM_MERGE_ACTION } from './room-merge-action.js';
import { roomCallerOf } from './room-door-caller.js';

/** `rooms.merge_work`: bring an agent's work into the room. */
export const roomMergeDoor = defineCapability({
  id: 'rooms.merge_work',
  title: 'Bring an agent’s work into the room',
  description:
    'Merges an agent’s branch into the room’s `main`, in the room’s own checkout, and posts one line in the room saying what landed. Merges into one room run **one at a time**: a second caller waits its turn, and is refused `429 merge_in_flight` only if the wait runs out or the queue was already full, with a `Retry-After` in seconds. Nothing here can rewrite history: there is no force, no reset and no push. Naming a `worktree` merges somebody else’s working copy and is owner-only (`403 operator_only`); an agent omits it and merges its own. An agent’s call follows the same permission as its `merge_to_room_main` tool.',
  tier: 'act',
  area: null,
  areaNote:
    'an agent’s call is decided as `rooms.merge`; the merge service asks who may merge itself',
  approvalSubject: ROOM_MERGE_ACTION.approvalSubject,
  input: z
    .object({ roomId: z.string().describe('The room, by its id.') })
    .extend(MergeRoomRepoRequestSchema.shape),
  output: RoomMergeResultSchema,
  surfaces: {
    http: {
      method: 'post',
      path: '/api/rooms/{id}/repo/merge',
      params: { id: 'roomId' },
      roomCaller: true,
      retryAfter: true,
    },
  },
  httpErrors: {
    400: { description: 'The request did not carry a summary anybody could read.' },
    403: {
      description:
        'Only the owner may merge somebody else’s working copy (`operator_only`), or merging is blocked for this agent.',
    },
    404: {
      description: '`room_not_found`: no such room, or the caller isn’t on its roster.',
    },
    409: {
      description:
        'The merge was refused, and `code` says why: `conflict` (the working copy has changes nobody committed, the room has moved on, or a shortcut points outside the room’s files), `file_too_large`, `repo_cap_exceeded` or `main_checkout_dirty` (something outside DorkOS wrote in the room’s own copy). Nothing was changed.',
    },
  },
  // The merge service refuses an agent that names a working copy, so nobody is asked about it.
  refuseEarly: async (_deps, { worktree }, context) => {
    if (context.identity && worktree !== undefined) {
      throw new RoomError('OPERATOR_ONLY', 'Only you can merge somebody else’s working copy');
    }
  },
  escalate: async (_deps, { context }, permissionFor) =>
    context.identity
      ? { action: ROOM_MERGE_ACTION, permission: await permissionFor(ROOM_MERGE_ACTION) }
      : null,
  invoke: async (_deps, { roomId, summary, worktree }, context) => {
    const caller = roomCallerOf(context, 'rooms.merge_work');
    try {
      return await getRoomMergeService().merge(roomId, caller.viewer(), {
        summary,
        ...(worktree !== undefined ? { worktree } : {}),
      });
    } catch (err) {
      // A 429 that says "come back" without saying when leaves a client to guess: the room's
      // merge queue has a real number for it, the wait the next caller would get.
      if (err instanceof RoomError && err.code === 'MERGE_IN_FLIGHT') {
        context.httpAnswer?.retryAfter(readRoomRepoConfig().mergeQueueWaitMs);
      }
      throw err;
    }
  },
});
