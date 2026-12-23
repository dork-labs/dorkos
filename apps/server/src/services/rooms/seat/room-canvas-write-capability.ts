/**
 * The rooms half of `control_ui` for a command going to a room (spec
 * `computer-side-starts-alone` §5.11): an internal capability, with no MCP,
 * CLI or HTTP surface, that the browser seat reaches only as an inner call
 * through the tools port.
 *
 * Two writes go through it: a room turn's own command (spec `room-canvas` §5.2),
 * and a canvas command `target` sends to another room the caller is in (spec
 * `canvas-agent-seat` §9). Both run in the same order:
 *
 * 1. **Membership first.** The author is the outer caller's own identity on the
 *    inner call's context, never an input, and a room it is not in answers as
 *    one that does not exist, before anything runs ({@link ./seat-room-caller}).
 * 2. **Media**: a local picture or PDF is copied into the room, so every member
 *    sees it. An archived room gets no copy; its writer refuses it next.
 * 3. **The write**, through the room's one canvas writer.
 *
 * The outer handler has already asked whether the files the command names may
 * go on this room's canvas, against the folders `rooms.read_canvas_folders`
 * named (DOR-3519). The folders and the turn are inputs it read off the turn
 * the runner recorded; who writes, and where it may, are not.
 *
 * @module services/rooms/seat/room-canvas-write-capability
 */
import { z } from 'zod';
import { UiCommandSchema } from '@dorkos/shared/schemas';
import type { UiCommand } from '@dorkos/shared/types';
import type { CanvasApplyResult } from '../../canvas/index.js';
import { defineCapability } from '../../core/capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../../core/capabilities/context/invocation-context.js';
import { shareRoomCanvasMedia } from '../canvas/room-canvas-media.js';
import { RoomError } from '../room-errors.js';
import type { RoomService } from '../room-service.js';
import { refuseOutsideSubCall, seatRoomMembership, seatRooms } from './seat-room-caller.js';

/** The internal capability's id. */
export const APPLY_ROOM_CANVAS_COMMAND = 'rooms.apply_canvas_command';

/**
 * What a session with no agent behind it is told when it targets a room: a
 * targeted write is posted in somebody's name, and there is nobody to be. It is
 * refused rather than written as the person, which a fallback would pick.
 */
const NEEDS_AN_AGENT =
  'This session is not an agent, so it has no membership to put something on a room with. Open the canvas here instead, or post to the room.';

/** What an agent is told when a room it targets is gone, the same as one it is not in. */
const NO_SUCH_ROOM =
  'No such room. Check the id — get_room or list_member_rooms will tell you which rooms you are in.';

/** What a fault the agent cannot act on is told. */
const UNREACHABLE = 'That room’s canvas could not be reached just now.';

/** What the write answers, as plain data the outer handler turns into the tool's answer. */
export type RoomCanvasWrite =
  | {
      readonly kind: 'applied';
      /** The command as written: a local media file points at the room's copy. */
      readonly command: UiCommand;
      /** Who wrote it: the caller's own author, for the outer handler's read mark. */
      readonly authorId: string;
      readonly documentId: string;
      readonly rev: number;
      readonly viewers: number;
    }
  | { readonly kind: 'refused'; readonly reason: string };

const InputSchema = z.object({
  roomId: z.string().min(1),
  command: UiCommandSchema,
  /** The folder the turn was placed in, which the outer handler read off its turn facts. */
  cwd: z.string().min(1).optional(),
  /** The agent's copy of the turn's room's files, when it has one, for the document's label. */
  worktree: z.string().min(1).optional(),
  /** A room turn's own write: the turn the runner recorded. Absent for a targeted write. */
  turn: z
    .object({
      turnId: z.string().min(1),
      aheadOfMain: z.number().int().nullable().optional(),
    })
    .optional(),
});

type Input = z.infer<typeof InputSchema>;

/**
 * Write the command through the room's one canvas writer: a room turn's own
 * ledger and allowance, or a targeted write's, keyed on the calling chat.
 *
 * @param rooms - The rooms service.
 * @param input - The parsed input.
 * @param authorId - The caller's author, from its identity.
 * @param command - The command, its media pointing at the room's copy.
 * @param sessionId - The calling chat, for a targeted write's ledger.
 */
function writeToRoom(
  rooms: RoomService,
  input: Input,
  authorId: string,
  command: UiCommand,
  sessionId: string
): CanvasApplyResult {
  const placed = {
    // The turn's own directory, and its copy of the room's files, so a document naming a file
    // inside that copy is labelled as the copy (spec `agent-home-desk` §5.6).
    ...(input.cwd !== undefined ? { cwd: input.cwd } : {}),
    ...(input.worktree !== undefined ? { worktree: input.worktree } : {}),
  };
  if (input.turn === undefined) {
    try {
      return rooms.canvas.applyTargeted({
        sessionId,
        roomId: input.roomId,
        authorId,
        command,
        ...placed,
      });
    } catch (err) {
      const gone = err instanceof RoomError && err.code === 'ROOM_NOT_FOUND';
      return { applied: false, code: 'ROOM_NOT_FOUND', reason: gone ? NO_SUCH_ROOM : UNREACHABLE };
    }
  }
  try {
    return rooms.canvas.apply({
      roomId: input.roomId,
      authorId,
      turnId: input.turn.turnId,
      command,
      ...placed,
      ...(input.turn.aheadOfMain !== undefined ? { aheadOfMain: input.turn.aheadOfMain } : {}),
    });
  } catch (err) {
    return {
      applied: false,
      code: 'ROOM_NOT_FOUND',
      reason: err instanceof RoomError ? err.message : UNREACHABLE,
    };
  }
}

/**
 * Run one room write for the caller, in the order the module doc gives.
 *
 * @param input - The parsed input.
 * @param context - The inner call's context; its identity names the author.
 * @throws {CapabilityToolError} `ROOM_NOT_FOUND` for a non-member, or with no rooms service.
 */
async function applyRoomCanvasCommand(
  input: Input,
  context: CapabilityHandlerContext
): Promise<RoomCanvasWrite> {
  // A targeted write from a chat with no agent behind it: nobody to write as.
  if (input.turn === undefined && context.identity === undefined) {
    return { kind: 'refused', reason: NEEDS_AN_AGENT };
  }
  const sessionId = context.sessionId;
  if (sessionId === undefined) return { kind: 'refused', reason: UNREACHABLE };
  const rooms = seatRooms();
  const { authorId, archived } = seatRoomMembership(rooms, input.roomId, context, 'write');

  let command = input.command;
  if (!archived) {
    try {
      command = await shareRoomCanvasMedia(() => rooms, {
        roomId: input.roomId,
        authorId,
        command: input.command,
        cwd: input.cwd,
      });
    } catch (err) {
      return {
        kind: 'refused',
        reason:
          err instanceof RoomError
            ? err.message
            : 'That file could not be put on the room’s canvas just now.',
      };
    }
  }

  const applied = writeToRoom(rooms, input, authorId, command, sessionId);
  if (!applied.applied) return { kind: 'refused', reason: applied.reason };
  return {
    kind: 'applied',
    command,
    authorId,
    documentId: applied.documentId,
    rev: applied.rev,
    viewers: applied.viewers,
  };
}

/** `rooms.apply_canvas_command`: put one `control_ui` command on a room the caller is in. */
export const applyRoomCanvasCommandCapability = defineCapability({
  id: APPLY_ROOM_CANVAS_COMMAND,
  title: 'Put a canvas command on a room the caller is in',
  description:
    'Internal: a room turn’s control_ui command, or one targeted at another room, written ' +
    'to that room’s canvas. Reached only from inside control_ui.',
  // The outer control_ui's own tier and area: the inner write is decided at the same level.
  tier: 'act',
  area: null,
  areaNote: "the agent's own window seat, written for control_ui",
  // No author: the caller's own identity decides who writes, and where (seat-room-caller).
  input: InputSchema,
  output: z.unknown(),
  surfaces: {},
  invoke: async (_deps, input, context): Promise<RoomCanvasWrite> => {
    refuseOutsideSubCall(APPLY_ROOM_CANVAS_COMMAND, context);
    return applyRoomCanvasCommand(input, context);
  },
});
