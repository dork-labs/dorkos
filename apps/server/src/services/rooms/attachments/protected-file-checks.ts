/**
 * The rooms domain's early protected-file checks (DOR-4060), asked before the
 * permission gate so no level, card or saved "Always allow" reaches them:
 * `post_to_room` naming a protected or hard-linked file as an attachment, and
 * `read_canvas` of a document whose file is one.
 *
 * The handlers ask the same rules again when they read (`readOwnFile`,
 * `readCanvasFileText`); this is the answer that comes first.
 *
 * It also registers the hold a marked turn's `post_to_room` gets when the room
 * is not team-only (`registerMarkedHoldByInput`), read from the same arguments.
 *
 * @module services/rooms/attachments/protected-file-checks
 */
import type { UiCommand } from '@dorkos/shared/types';
import { canvasSourcePath, canvasSourceRefusal } from '../../canvas/index.js';
import {
  registerMarkedHoldByInput,
  registerPreGateRefusal,
} from '../../core/capabilities/pre-gate-refusals.js';
import { protectedSourceRefusal } from '../../core/protected-paths/protected-file-guard.js';
import { attachesOnlyOwnFiles, ownRoomReplyAllowed } from '../limits/own-room-reply.js';
import { getRoomService } from '../index.js';
import { authorRoomViewer } from '../../core/member-checks/member-gate.js';
import { roomAuthorFacts } from '../service/room-author-facts.js';
import { roomWorkSpace } from '../service/room-work-space.js';
import { requireRoomDeps } from '../service/room-capability-answers.js';
import type { CapabilityDeps } from '../../core/capabilities/index.js';

/**
 * A `rooms.post` call's arguments → whether every file it attaches is the agent's own, as the
 * early check found it with the caller's folder. Keyed by the arguments object the registry hands
 * both checks, so two calls never read each other's answer. A call this never saw has no answer,
 * which keeps the card.
 */
const ownFilesOnly = new WeakMap<object, boolean>();

/**
 * Why a canvas command's file may not go on a room's canvas (DOR-4060), in the sentence the
 * agent reads, or `null`: the browser seat's room write asks it again before it copies a byte.
 *
 * @param command - The validated `control_ui` command.
 * @param cwd - Where the turn stands; a relative path resolves against it.
 */
export function protectedCanvasCommandRefusal(
  command: UiCommand,
  cwd: string | undefined
): string | null {
  return canvasSourceRefusal(command, cwd)?.message ?? null;
}

/** The running server's rooms service, or `undefined` before one is set. */
function activeRooms(): ReturnType<typeof getRoomService> | undefined {
  try {
    return getRoomService();
  } catch {
    return undefined;
  }
}

/** A string field off an unknown input, or `undefined`. */
function field(input: unknown, name: string): unknown {
  return typeof input === 'object' && input !== null
    ? (input as Record<string, unknown>)[name]
    : undefined;
}

/**
 * Register the rooms domain's early checks. Idempotent. Also the domain's dependency check: given
 * the registry's dependencies, it asserts the rooms service is there and judges room posts with
 * that service; with none (at load), with the active one.
 *
 * @param deps - The registry's dependencies, when it is being composed.
 */
export function registerRoomPreGateChecks(deps?: CapabilityDeps): void {
  const service = deps === undefined ? undefined : requireRoomDeps(deps);
  // A marked turn's post into a room with anyone outside the team in it, or one that cannot be
  // judged (archived, missing, bridged, in a shared space, with a guest), asks a person first,
  // or is refused when nobody can answer (spec `fewer-asks` §8.2.1). A team-only room posts as
  // before; a clean turn never reaches this. A draft handed to the agent's seat in the room is
  // not a post: the seat posts it in a turn that carries the mark, and is held there.
  registerMarkedHoldByInput('rooms.post', 'rooms', (input, caller) => {
    const roomId = field(input, 'roomId');
    if (typeof roomId !== 'string') return 'rooms';
    // The running server's rooms first: a registry composed later never swaps them out.
    const rooms = activeRooms() ?? service ?? getRoomService();
    if (rooms.teamForReads(roomId) !== null) return undefined;
    const { sessionId, agentPath } = caller;
    if (sessionId === undefined || agentPath === undefined) return 'rooms';
    const authors = rooms.authorRegistry.agentRowsAt(agentPath);
    // Not the seat under any of the agent's names: the call hands off, or is refused.
    const handsOff =
      authors.length > 0 &&
      authors.every((author) => !rooms.handoffs.isSeat(roomId, author.id, sessionId));
    if (handsOff) return undefined;
    // A reply into the one room whose own words were all the turn took posts without a card,
    // and says so on the record once it lands (§8.2.1, the same-room reply rule). A file that is
    // not the agent's own (another room's projected attachment, anything outside its folder) is
    // a second source, so the card stays. Posts only: nothing else.
    // The yes is kept for this call alone, by its parsed input, for the post it writes.
    if (typeof input !== 'object' || input === null || ownFilesOnly.get(input) !== true) {
      return 'rooms';
    }
    return ownRoomReplyAllowed(sessionId, agentPath, roomId, input) ? undefined : 'rooms';
  });

  registerPreGateRefusal('rooms.post', (input, caller) => {
    const attachments = field(input, 'attachments');
    // What the hold above reads for this same call: it is not handed the caller's folder.
    if (typeof input === 'object' && input !== null) {
      ownFilesOnly.set(input, attachesOnlyOwnFiles(attachments, caller.cwd));
    }
    if (!Array.isArray(attachments) || caller.cwd === undefined) return null;
    for (const named of attachments) {
      if (typeof named !== 'string') continue;
      const refused = protectedSourceRefusal(named, caller.cwd);
      if (refused) return refused.message;
    }
    return null;
  });

  registerPreGateRefusal('rooms.read_canvas', (input, caller) => {
    const roomId = field(input, 'roomId');
    const documentId = field(input, 'documentId');
    if (typeof roomId !== 'string' || typeof documentId !== 'string') return null;
    if (caller.agentPath === undefined) return null;
    const rooms = getRoomService();
    // Only for a member: anyone else gets the handler's own not-found, which names no file.
    const member = rooms.authorRegistry.agentRowsAt(caller.agentPath).some((author) => {
      try {
        rooms.requireMembership(roomId, authorRoomViewer(roomAuthorFacts(author), roomWorkSpace()));
        return true;
      } catch {
        return false;
      }
    });
    if (!member) return null;
    const canvas = rooms.canvas;
    const document = canvas.get(roomId, documentId);
    const source = document ? canvasSourcePath(document.content) : null;
    const tree = canvas.resolvedTreeOf(roomId, documentId);
    if (source === null || tree === null) return null;
    return protectedSourceRefusal(source, tree)?.message ?? null;
  });
}
