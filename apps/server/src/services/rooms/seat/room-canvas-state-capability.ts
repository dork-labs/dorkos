/**
 * The rooms half of the browser seat's `get_ui_state` inside a room turn (spec
 * `computer-side-starts-alone` §5.11): an internal capability, with no MCP, CLI
 * or HTTP surface, that the browser seat reaches only as an inner call through
 * the tools port.
 *
 * It reads one room's shared table: its documents, its live readers, and the
 * last document the caller put there. The room is an input (the outer handler
 * reads it off the turn the runner recorded); **the author never is**: it is the
 * outer caller's own verified agent identity, carried on the inner call's
 * context, and the room is read only when that author is on its roster in the
 * home's membership record ({@link ./seat-room-caller}).
 *
 * @module services/rooms/seat/room-canvas-state-capability
 */
import { z } from 'zod';
import {
  defineCapability,
  type CapabilityDomain,
} from '../../core/capabilities/capability-definition.js';
import { logger } from '../../../lib/logger.js';
import { getRoomService } from '../index.js';
import { requireSeatRoomMember, refuseOutsideSubCall } from './seat-room-caller.js';
import { applyRoomCanvasCommandCapability } from './room-canvas-write-capability.js';
import { readRoomCanvasFoldersCapability } from './room-canvas-folders-capability.js';

/** The internal capability's id. */
export const READ_ROOM_CANVAS_STATE = 'rooms.read_room_canvas_state';

/** One document as `get_ui_state` lists it in a room. */
export interface RoomStateDocument {
  readonly id: string;
  readonly type: string;
  readonly title: string;
  readonly author: string;
  readonly pinned: boolean;
}

/** What the inner read answers: the room's table, or that it could not be reached. */
export type RoomCanvasStateRead =
  | { readonly kind: 'unreachable' }
  | {
      readonly kind: 'state';
      readonly viewers: number;
      readonly yourLastDocumentId: string | null;
      readonly documents: readonly RoomStateDocument[];
    };

/**
 * Read one room's shared table for a member of it. A rooms subsystem this
 * process never stood up degrades to `unreachable`, which the outer tool turns
 * into a sentence.
 *
 * @param roomId - The room the turn is answering in.
 * @param context - The inner call's context, whose identity names the author.
 * @throws {CapabilityToolError} `ROOM_NOT_FOUND` when the caller is not a member.
 */
function readRoomCanvasState(
  roomId: string,
  context: Parameters<typeof requireSeatRoomMember>[2]
): RoomCanvasStateRead {
  let rooms;
  try {
    rooms = getRoomService();
  } catch (err) {
    logger.warn('[canvas] a room’s table could not be read for get_ui_state', {
      roomId,
      error: err instanceof Error ? err.message : String(err),
    });
    return { kind: 'unreachable' };
  }
  const authorId = requireSeatRoomMember(rooms, roomId, context);
  const canvas = rooms.canvas;
  const documents = canvas.list(roomId);
  return {
    kind: 'state',
    viewers: canvas.viewers(roomId),
    yourLastDocumentId: canvas.lastDocumentFor(roomId, authorId)?.id ?? null,
    documents: documents.map((document) => ({
      id: document.id,
      type: document.contentType,
      title: document.title,
      author: document.authorId,
      pinned: document.pinned,
    })),
  };
}

const readRoomCanvasStateCapability = defineCapability({
  id: READ_ROOM_CANVAS_STATE,
  title: 'Read the table of the room a turn is answering in',
  description:
    'Internal: the browser seat’s read of the room its turn is answering in. ' +
    'Reached only from inside get_ui_state.',
  tier: 'observe',
  area: null,
  areaNote: "the agent's own window seat, read for get_ui_state",
  // No author field: an `authorId` a caller sends is stripped by the parse and never read.
  input: z.object({ roomId: z.string().min(1) }),
  output: z.unknown(),
  surfaces: {},
  invoke: async (_deps, input, context) => {
    refuseOutsideSubCall(READ_ROOM_CANVAS_STATE, context);
    return readRoomCanvasState(input.roomId, context);
  },
});

/** The rooms' internal capabilities for the browser seat (§5.11). */
export const roomsSeatDomain: CapabilityDomain = {
  name: 'rooms',
  assertDeps: () => undefined,
  capabilities: [
    readRoomCanvasStateCapability,
    readRoomCanvasFoldersCapability,
    applyRoomCanvasCommandCapability,
  ],
};
