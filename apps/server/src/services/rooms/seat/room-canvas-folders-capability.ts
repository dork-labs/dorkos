/**
 * Where a room keeps files its canvas may show (DOR-3519), for `control_ui`'s
 * placement check before a room write (spec `computer-side-starts-alone`
 * §5.11): an internal capability, with no MCP, CLI or HTTP surface, that the
 * browser seat reaches only as an inner call through the tools port.
 *
 * A room's canvas takes files from the agent's folder, the agent's copy of that
 * room's files (which the turn was placed with), and the room's shared `repo/`.
 * This answers the last of those from the repo service, so the browser seat
 * imports neither it nor the rooms. The caller must be a member of the room
 * ({@link ./seat-room-caller}); a non-member is refused before any path is read.
 *
 * @module services/rooms/seat/room-canvas-folders-capability
 */
import { z } from 'zod';
import { defineCapability } from '../../core/capabilities/capability-definition.js';
import { tryGetRoomRepoService } from '../index.js';
import {
  refuseOutsideSubCall,
  refuseTargetWithoutAgent,
  requireSeatRoomMember,
  seatRooms,
} from './seat-room-caller.js';

/** The internal capability's id. */
const READ_ROOM_CANVAS_FOLDERS = 'rooms.read_canvas_folders';

/** What the read answers: the room's shared `repo/` folder, or `null` when it has none. */
export interface RoomCanvasFolders {
  readonly repo: string | null;
}

/**
 * The room's shared `repo/` folder, when it has one.
 *
 * @param roomId - The room the command is going to.
 */
function roomRepoFolder(roomId: string): string | null {
  try {
    return tryGetRoomRepoService()?.repoPathFor(roomId) ?? null;
  } catch {
    // An id that could be read as a path has no repo; the room refuses it later.
    return null;
  }
}

/** `rooms.read_canvas_folders`: the folders of a room the caller is in that its canvas reads. */
export const readRoomCanvasFoldersCapability = defineCapability({
  id: READ_ROOM_CANVAS_FOLDERS,
  title: 'Read where a room keeps files its canvas may show',
  description:
    'Internal: the shared folder of a room the caller is in, for the canvas placement check. ' +
    'Reached only from inside control_ui.',
  tier: 'observe',
  area: null,
  areaNote: "the agent's own window seat, read for control_ui",
  // No author: the caller's own identity decides membership (seat-room-caller).
  input: z.object({
    roomId: z.string().min(1),
    // A targeted write's read: a chat with no agent hears why first. It can only refuse more.
    targeted: z.boolean().optional(),
  }),
  output: z.unknown(),
  surfaces: {},
  invoke: async (_deps, input, context): Promise<RoomCanvasFolders> => {
    refuseOutsideSubCall(READ_ROOM_CANVAS_FOLDERS, context);
    if (input.targeted === true) refuseTargetWithoutAgent(context);
    requireSeatRoomMember(seatRooms(), input.roomId, context, 'read');
    return { repo: roomRepoFolder(input.roomId) };
  },
});
