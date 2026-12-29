/**
 * Giving a room files of its own from the app, on the capability mount (DOR-4978):
 * `rooms.start_files` at `POST /api/rooms/{id}/repo` (spec `project-rooms` §3.2), once a hand
 * route in `routes/room-files.ts`.
 *
 * It makes the room's home directory, an empty git repo whose branch is `main`, and a first
 * `ROOM.md` committed as whoever asked, then posts one line saying who set the files up. It has an
 * id of its own beside `rooms.set_up_files`, the `set_up_room_files` tool over the same service,
 * because the answers differ: the tool says whether it made them, and this answers the files.
 *
 * **Who may: the room routes' own caller** (`http.roomCaller`), and any member, an agent included
 * (DOR-3468). A room the caller can't see answers as one that doesn't exist (DOR-1429).
 *
 * **Idempotent.** A room that already has files answers `409 room_repo_exists` carrying them, so a
 * client that lost the answer to its first call can carry on with the second.
 *
 * **Never from the network**, as before: the central network list refuses a write under a room's
 * files before routing, and the capability declares no network mode.
 *
 * @module services/rooms/doors/room-start-files-door
 */
import { z } from 'zod';
import { defineCapability } from '../../core/capabilities/capability-definition.js';
import { getRoomRepoService } from '../index.js';
import { announceFilesSetUp } from '../repo/room-setup-capability.js';
import { refusingSafely, RoomRepoExistsError } from '../repo/room-write-refusals.js';
import { requireRoomDeps } from '../service/room-capability-answers.js';
import { roomCallerOf } from './room-door-caller.js';

/**
 * The documentation shape of a room's repo binding.
 *
 * The authority is `RoomRepoSidecarSchema` in `@dorkos/shared/room-repo`; this
 * restates it because that schema narrows `mode` through a `refine`, which
 * zod-to-openapi renders as an unhelpful union rather than as the single value
 * this build ever writes.
 *
 * **Exported so the drift can be tested rather than promised.** A hand-kept
 * copy is a copy that goes stale the day a field is added, and the symptom
 * would be an API reference quietly describing a shape the server no longer
 * sends. `export-openapi.test.ts` asserts this key set equals the real
 * schema's, so adding a field to the sidecar and not to this reddens.
 *
 * @internal Exported for testing.
 */
export const LocalRoomRepoSchema = z
  .object({
    roomId: z.string(),
    mode: z.literal('owned').describe("Always 'owned'; linked repos are reserved and refused."),
    createdAt: z.string(),
    createdBy: z.string().describe('The author id of whoever set the files up.'),
    defaultBranch: z.literal('main'),
    caps: z.object({
      maxFileBytes: z.number().int(),
      maxRepoBytes: z.number().int(),
      maxRoomMdBytes: z.number().int(),
    }),
    lastMergeSeq: z
      .number()
      .int()
      .nullable()
      .describe('The room entry seq of the last merge, or null when nothing has merged yet.'),
  })
  .openapi('RoomRepo');

/** `rooms.start_files`: give a room files of its own. */
export const roomStartFilesDoor = defineCapability({
  id: 'rooms.start_files',
  title: 'Give a room files of its own',
  description:
    'Creates the room’s own git repo — a home directory under the DorkOS data directory, an empty checkout whose branch is `main`, and a first `ROOM.md` committed as whoever asked. There is nothing to configure. **Any member of the room may call it, an agent included.** A room the caller cannot see answers 404, the same way reading it does. An archived room answers 409 `room_archived`; bring it back before giving it files. Calling it twice is safe: the second call answers 409 `room_repo_exists` carrying the binding that is already there, and makes no second commit. With room files switched off in settings, 409 `room_repos_disabled` — and nothing on disk is touched, so switching them back on returns everything.',
  tier: 'act',
  area: null,
  areaNote: 'a room the caller is in; the room asks for membership itself',
  input: z.object({ roomId: z.string().describe('The room, by its id.') }),
  output: z.object({ repo: LocalRoomRepoSchema }),
  surfaces: {
    http: {
      method: 'post',
      path: '/api/rooms/{id}/repo',
      params: { id: 'roomId' },
      success: 201,
      roomCaller: true,
    },
  },
  httpErrors: {
    404: {
      description: '`room_not_found`: no such room, or the caller isn’t on its roster.',
    },
    409: {
      description:
        'The room already has files (`room_repo_exists`, with the existing binding as `repo`), is archived (`room_archived`), or room files are switched off on this install (`room_repos_disabled`).',
    },
  },
  invoke: async (deps, { roomId }, context) => {
    const rooms = requireRoomDeps(deps);
    const caller = roomCallerOf(context, 'rooms.start_files');
    return refusingSafely('rooms.start_files', async () => {
      const result = await getRoomRepoService().enable(roomId, caller.viewer());
      if (!result.created) throw new RoomRepoExistsError(result.repo);
      // The caller carries an id and a kind, never a name, so the name is read from the store.
      const name = rooms.authorRegistry.getById(caller.author.id)?.displayName ?? 'Someone';
      announceFilesSetUp(rooms, roomId, name);
      return { repo: result.repo };
    });
  },
});
