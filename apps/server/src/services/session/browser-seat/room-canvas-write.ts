/**
 * `control_ui`'s write to a room through the tools port's sub-call door (spec
 * `computer-side-starts-alone` §5.11): a room turn's own command, or a canvas
 * command `target` sends to another room. Two inner calls, in this order:
 *
 * 1. `rooms.read_canvas_folders`: the room's shared `repo/`, for a member only,
 *    so the placement check (DOR-3519) can name every folder the room's canvas
 *    takes files from. A room the caller is not in is refused here, before any
 *    path is read, exactly as one that does not exist.
 * 2. `rooms.apply_canvas_command`: the media copy and the write, as the caller.
 *
 * This file imports no space-side code: the placement check itself is handed in
 * by `ui-control`, and the rest is the inner capabilities'.
 *
 * @module services/session/browser-seat/room-canvas-write
 */
import type { UiCommand } from '@dorkos/shared/types';
import type { UiSubCall } from './ui-state-report.js';

/** What the room write came to, for `control_ui` to answer or throw. */
export type RoomWriteOutcome =
  | {
      readonly kind: 'applied';
      /** The command as written: a local media file points at the room's copy. */
      readonly command: UiCommand;
      /** Who wrote it: the caller's own author, as the room resolved it. */
      readonly authorId: string;
      readonly documentId: string;
      readonly rev: number;
      readonly viewers: number;
    }
  /** A gate's own answer (an ask), handed on as the tool's, as `get_ui_state` does. */
  | { readonly kind: 'answer'; readonly answer: Record<string, unknown> }
  /** A file the canvas will not show (DOR-3519): its code and the sentence naming it. */
  | { readonly kind: 'outside'; readonly code: string; readonly message: string }
  /** The room said no, or could not be reached: the sentence the agent reads. */
  | { readonly kind: 'refused'; readonly reason: string };

/** What the room write is told, besides the command. */
export interface RoomWriteInput {
  /** The room the command is going to. */
  readonly roomId: string;
  /** The validated command. */
  readonly command: UiCommand;
  /** The agent's copy of the turn's room's files, a folder the placement check takes. */
  readonly worktree?: string;
  /** Whether this is a room turn's own write, rather than a targeted one. */
  readonly ownTurn: boolean;
}

/**
 * The placement check over a room's folders: `null`, the refusal's code and
 * sentence, or, for one of the install's own pages, the command to write instead.
 */
export type RoomPlacementCheck = (
  roomFolders: readonly string[]
) => Promise<
  | { readonly code: 'OWN_PAGE'; readonly command: UiCommand }
  | { readonly code: string; readonly message: string }
  | null
>;

/** What a surface with no door, or a fault, is told. */
const UNREACHABLE = 'That room’s canvas could not be reached just now.';

/**
 * A value from an inner call's output: an object, or the JSON text of one.
 *
 * @param output - The inner call's output or refusal text.
 */
function parsed(output: unknown): Record<string, unknown> | undefined {
  let value = output;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return undefined;
    }
  }
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

/** The rooms' own refusals, whose sentence the agent reads as the room said it. */
const ROOM_REFUSALS = new Set(['ROOM_NOT_FOUND', 'NEEDS_AN_AGENT']);

/**
 * A refused inner call as the room's refusal: a room the caller is not in reads
 * exactly as one that does not exist, and a chat with no agent hears that it is
 * none, each in the room's own sentence; anything else (a port refusal, a
 * fault) as a room that could not be reached.
 *
 * @param refusal - The inner call's refusal: the code the port read off it, and its text.
 */
function refusedOf(refusal: { readonly code: string; readonly message: string }): RoomWriteOutcome {
  if (!ROOM_REFUSALS.has(refusal.code)) return { kind: 'refused', reason: UNREACHABLE };
  // The room's own sentence is the payload's `reason`; the code was read once, by the port.
  const reason = parsed(refusal.message)?.reason;
  return { kind: 'refused', reason: typeof reason === 'string' ? reason : UNREACHABLE };
}

/**
 * Put one command on a room's canvas through the two inner calls.
 *
 * @param subCall - The tools port's door, as the handler context carries it.
 * @param input - The room, the command, and the folders and turn the runner recorded.
 * @param checkPlacement - The placement check, over the room's folders.
 * @returns What happened, ready to answer or throw.
 */
export async function writeToRoomCanvas(
  subCall: UiSubCall | undefined,
  input: RoomWriteInput,
  checkPlacement: RoomPlacementCheck
): Promise<RoomWriteOutcome> {
  const { roomId } = input;
  let { command } = input;
  if (subCall === undefined) return { kind: 'refused', reason: UNREACHABLE };

  const read = await subCall('rooms.read_canvas_folders', {
    roomId,
    ...(input.ownTurn ? {} : { targeted: true }),
  });
  if (!read.ok) return refusedOf(read);
  const folders = parsed(read.output);
  if (folders === undefined) return { kind: 'refused', reason: UNREACHABLE };
  if (!('repo' in folders)) return { kind: 'answer', answer: folders };
  const outside = await checkPlacement([
    // The agent's copy of THIS room's files counts only on its own turn: a targeted write to
    // another room never carries this room's copy along.
    ...(input.ownTurn && input.worktree !== undefined ? [input.worktree] : []),
    ...(typeof folders.repo === 'string' ? [folders.repo] : []),
  ]);
  if (outside !== null && 'command' in outside) command = outside.command;
  else if (outside !== null) {
    return { kind: 'outside', code: outside.code, message: outside.message };
  }

  // The room reads the turn and its folders off the server's record; only the room and command go.
  const outcome = await subCall('rooms.apply_canvas_command', { roomId, command });
  if (!outcome.ok) return refusedOf(outcome);
  const write = parsed(outcome.output);
  if (write === undefined) return { kind: 'refused', reason: UNREACHABLE };
  if (write.kind === 'refused' && typeof write.reason === 'string') {
    return { kind: 'refused', reason: write.reason };
  }
  if (
    write.kind === 'applied' &&
    typeof write.documentId === 'string' &&
    typeof write.authorId === 'string' &&
    typeof write.rev === 'number' &&
    typeof write.viewers === 'number'
  ) {
    return {
      kind: 'applied',
      command: write.command as UiCommand,
      authorId: write.authorId,
      documentId: write.documentId,
      rev: write.rev,
      viewers: write.viewers,
    };
  }
  return { kind: 'answer', answer: write };
}
