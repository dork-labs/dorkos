/**
 * `rooms.repo_status`: where a room's files stand, for the `room_repo_status`
 * tool and for `GET /api/rooms/{id}/repo/status` (DOR-4978), from the same
 * service, so the explorer's pending-work badges and an agent read one answer.
 *
 * **Membership-gated exactly like a history read**, and answering "not a
 * member" as "no such room": what it reports is who in this room has unmerged
 * work, a fact about the room's members. The owner sees every room and is
 * still not a member of all of them (`RoomService.requireMembership`). It
 * reports slugs and display names, never the folder an agent lives in.
 *
 * On the HTTP doors it asks the room routes' own caller (`http.roomCaller`),
 * so a person, an agent and an outsider get what the hand route gave them;
 * over MCP it asks the room capability door, as every room tool does.
 *
 * @module server/services/rooms/repo/repo-status-capability
 */
import { z } from 'zod';
import { RoomRepoStatusSchema } from '@dorkos/shared/room-repo';
import { defineCapability } from '../../core/capabilities/capability-definition.js';
import {
  answeringAsync,
  requireMergeDeps,
  requireRoomDeps,
} from '../service/room-capability-answers.js';
import { callerViewer } from '../service/room-caller-author.js';

/** The capability itself, listed beside the other repo verbs in `roomsDomain`. */
export const repoStatusCapability = defineCapability({
  id: 'rooms.repo_status',
  title: 'Check the room’s files',
  description:
    'See where this room’s files stand: what the room’s own copy is at, and for every agent ' +
    'in the room, how far its working copy has run ahead and how far behind. ' +
    'Use it before you merge, to find out whether you need to sync first, and to see whether ' +
    'anyone is sitting on work nobody has merged. ' +
    'It reads only — it changes nothing and merges nothing.',
  tier: 'observe',
  area: null,
  areaNote: 'reading',
  input: z.object({
    roomId: z
      .string()
      .describe('The room to look at, by its id — not its #name. You must be a member of it.'),
  }),
  output: RoomRepoStatusSchema,
  surfaces: {
    mcp: {
      toolName: 'room_repo_status',
      servers: ['in-session', 'external'],
      annotations: { idempotentHint: true },
    },
    http: {
      method: 'get',
      path: '/api/rooms/{id}/repo/status',
      params: { id: 'roomId' },
      roomCaller: true,
    },
  },
  httpErrors: {
    404: { description: '`room_not_found`: no such room, or the caller isn’t on its roster.' },
    409: {
      description:
        'The room has no files (`room_has_no_repo`), or room files are switched off on this ' +
        'install (`room_repos_disabled`).',
    },
  },
  invoke: async (deps, input, context) => {
    const rooms = requireRoomDeps(deps);
    const merges = requireMergeDeps(deps);
    // The HTTP doors: the room routes' caller, and their refusals (the mount answers them).
    if (context.roomCaller) return merges.status(input.roomId, context.roomCaller.viewer());
    let called: ReturnType<typeof callerViewer> | undefined;
    return answeringAsync(
      () => {
        called = callerViewer(rooms, context, 'read');
        return merges.status(input.roomId, called.viewer);
      },
      () => called?.viewer.may('rooms.see_error_detail') ?? false
    );
  },
});
