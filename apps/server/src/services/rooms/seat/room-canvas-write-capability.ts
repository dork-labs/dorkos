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
 * named (DOR-3519). Who writes, the turn, and the folders it is placed in are
 * never inputs: the identity is the caller's, and the turn and folders are the
 * server's record of the chat's room turn (`seat-room-turn.ts`).
 *
 * @module services/rooms/seat/room-canvas-write-capability
 */
import { z } from 'zod';
import { UiCommandSchema } from '@dorkos/shared/schemas';
import type { UiCommand } from '@dorkos/shared/types';
import type { CanvasApplyResult } from '../../canvas/index.js';
import { defineCapability } from '../../core/capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../../core/capabilities/context/invocation-context.js';
import { protectedCanvasCommandRefusal } from '../attachments/protected-file-checks.js';
import { shareRoomCanvasMedia } from '../canvas/room-canvas-media.js';
import { RoomError } from '../room-errors.js';
import type { RoomService } from '../room-service.js';
import {
  NEEDS_AN_AGENT,
  refuseOutsideSubCall,
  seatRoomMembership,
  seatRooms,
} from './seat-room-caller.js';
import { seatRoomTurnOf } from './seat-room-turn.js';

/** The internal capability's id. */
const APPLY_ROOM_CANVAS_COMMAND = 'rooms.apply_canvas_command';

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

// Only the room and the command: the turn, its folder and its copy of the room's files are the
// server's record (`seat-room-turn.ts`), so a field naming any of them is dropped here.
// The command is declared as a plain object and parsed against `UiCommandSchema` in the handler:
// that schema's widget variant is a `z.custom`, which has no JSON Schema, and every capability's
// input must serialize for the catalog.
const InputSchema = z.object({
  roomId: z.string().min(1),
  command: z.object({}).catchall(z.unknown()),
});

/** The input once its command has been parsed as a `control_ui` command. */
interface Input {
  readonly roomId: string;
  readonly command: UiCommand;
}

/** Where the write is placed, from the server's record and the caller's own folder. */
interface Placed {
  /** The room turn this is its own write of, or none for a targeted write. */
  readonly turn?: { readonly turnId: string; readonly aheadOfMain?: number | null };
  /** The folder the turn was placed in, else the caller's own. */
  readonly cwd?: string;
  /** The agent's copy of the turn's room's files, for the document's label. */
  readonly worktree?: string;
}

/**
 * The write's turn and folders: a chat's own room turn when the room it names
 * is that turn's room, else a targeted write. Read off the server's record of
 * the turn and the caller's verified folder, never off the input.
 *
 * @param roomId - The room the write names.
 * @param context - The inner call's context.
 */
function placedOf(roomId: string, context: CapabilityHandlerContext): Placed {
  const recorded = context.sessionId !== undefined ? seatRoomTurnOf(context.sessionId) : undefined;
  const cwd = recorded?.cwd ?? context.cwd;
  return {
    ...(recorded?.roomId === roomId
      ? {
          turn: {
            turnId: recorded.turnId,
            ...(recorded.aheadOfMain !== undefined ? { aheadOfMain: recorded.aheadOfMain } : {}),
          },
        }
      : {}),
    ...(cwd !== undefined ? { cwd } : {}),
    ...(recorded?.worktree !== undefined ? { worktree: recorded.worktree } : {}),
  };
}

/**
 * Write the command through the room's one canvas writer: a room turn's own
 * ledger and allowance, or a targeted write's, keyed on the calling chat.
 *
 * @param rooms - The rooms service.
 * @param input - The parsed input.
 * @param where - The turn and folders, from the server's record.
 * @param authorId - The caller's author, from its identity.
 * @param command - The command, its media pointing at the room's copy.
 * @param sessionId - The calling chat, for a targeted write's ledger.
 */
function writeToRoom(
  rooms: RoomService,
  input: Input,
  where: Placed,
  authorId: string,
  command: UiCommand,
  sessionId: string
): CanvasApplyResult {
  const placed = {
    // The turn's own directory, and its copy of the room's files, so a document naming a file
    // inside that copy is labelled as the copy (spec `agent-home-desk` §5.6).
    ...(where.cwd !== undefined ? { cwd: where.cwd } : {}),
    ...(where.worktree !== undefined ? { worktree: where.worktree } : {}),
  };
  const turn = where.turn;
  if (turn === undefined) {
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
      turnId: turn.turnId,
      command,
      ...placed,
      ...(turn.aheadOfMain !== undefined ? { aheadOfMain: turn.aheadOfMain } : {}),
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
  const sessionId = context.sessionId;
  if (sessionId === undefined) return { kind: 'refused', reason: UNREACHABLE };
  const where = placedOf(input.roomId, context);
  // A targeted write from a chat with no agent behind it: nobody to write as.
  if (where.turn === undefined && context.identity === undefined) {
    return { kind: 'refused', reason: NEEDS_AN_AGENT };
  }
  const rooms = seatRooms();
  const { authorId, archived } = seatRoomMembership(rooms, input.roomId, context, 'write');

  // A protected file never reaches a room (DOR-4060), asked again here before any byte is copied:
  // the outer handler asked it, but this is the door the copy goes through.
  const protectedSource = protectedCanvasCommandRefusal(input.command, where.cwd);
  if (protectedSource !== null) return { kind: 'refused', reason: protectedSource };

  let command = input.command;
  if (!archived) {
    try {
      command = await shareRoomCanvasMedia(() => rooms, {
        roomId: input.roomId,
        authorId,
        command: input.command,
        cwd: where.cwd,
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

  const applied = writeToRoom(rooms, input, where, authorId, command, sessionId);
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
    const command = UiCommandSchema.safeParse(input.command);
    if (!command.success) return { kind: 'refused', reason: 'That is not a canvas command.' };
    return applyRoomCanvasCommand({ roomId: input.roomId, command: command.data }, context);
  },
});
