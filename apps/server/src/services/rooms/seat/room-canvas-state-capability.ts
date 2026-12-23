/**
 * The rooms half of the browser seat's `get_ui_state` inside a room turn (spec
 * `computer-side-starts-alone` §5.11): an internal capability, with no MCP, CLI
 * or HTTP surface, that the browser seat reaches only as an inner call through
 * the tools port.
 *
 * It reads one room's shared table: its documents, its live readers, and the
 * last document this turn's author put there. The room and the author are the
 * ones the room turn's runner recorded, which the outer handler read off its
 * turn facts; no agent argument reaches this input.
 *
 * @module services/rooms/seat/room-canvas-state-capability
 */
import { z } from 'zod';
import {
  CapabilityToolError,
  defineCapability,
  type CapabilityDomain,
} from '../../core/capabilities/capability-definition.js';
import { logger } from '../../../lib/logger.js';
import { getRoomService } from '../index.js';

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
 * Read one room's shared table. A rooms subsystem this process never stood up
 * degrades to `unreachable`, which the outer tool turns into a sentence.
 *
 * @param roomId - The room the turn is answering in.
 * @param authorId - The turn's author, as the runner resolved it.
 */
function readRoomCanvasState(roomId: string, authorId: string): RoomCanvasStateRead {
  let canvas;
  try {
    canvas = getRoomService().canvas;
  } catch (err) {
    logger.warn('[canvas] a room’s table could not be read for get_ui_state', {
      roomId,
      error: err instanceof Error ? err.message : String(err),
    });
    return { kind: 'unreachable' };
  }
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
  input: z.object({ roomId: z.string().min(1), authorId: z.string().min(1) }),
  output: z.unknown(),
  surfaces: {},
  invoke: async (_deps, input, context) => {
    // Only the tools port sets `subCallOf`; no surface copies it from a request (§5.11).
    if (context.subCallOf === undefined) {
      throw new CapabilityToolError({
        code: 'INTERNAL_CAPABILITY',
        error: `${READ_ROOM_CANVAS_STATE} is reached only from inside another DorkOS tool.`,
      });
    }
    return readRoomCanvasState(input.roomId, input.authorId);
  },
});

/** The rooms' internal capabilities for the browser seat (§5.11). */
export const roomsSeatDomain: CapabilityDomain = {
  name: 'rooms',
  assertDeps: () => undefined,
  capabilities: [readRoomCanvasStateCapability],
};
