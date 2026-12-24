/**
 * A room read passes on the sources of what it returned to the turn that read it (DOR-3969, spec
 * `fewer-asks` §8.2.1): `read_room_history`, `search_room_history` and `search_member_rooms`,
 * each hit judged by its own room (`room-read-sources.ts`). A room with anyone outside the team
 * in it passes on its stranger source when what came back holds outside words, by the same rule a
 * room turn answering those posts is marked by (`turn-ceiling.ts`). A team-only room passes on
 * nothing for the team's own words, and for a post written from a chat that had read outside
 * words, that chat's sources.
 *
 * The room lookups (`list_member_rooms`, `get_room`, `find_room`) return names, not posts. They mark
 * when a room returned has a member on a bridged chat, whose display name (and a bridged direct
 * message's title) a stranger wrote.
 *
 * A check that cannot be made marks: an unreadable answer fails closed.
 *
 * @module services/rooms/service/room-read-marks
 */
import type { ReadMarkSource } from '@dorkos/shared/computer-records';
import type { RoomEntry } from '@dorkos/shared/room-schemas';
import type { RoomViewer } from '../../core/member-checks/member-gate.js';
import {
  markCallerTurnOutsider,
  markCallerTurnWithSources,
  type CallerTurn,
} from '../../core/capabilities/mark-caller-turn.js';
import { isEntryAuthorExternal } from '../limits/turn-ceiling.js';
import { roomReadSources, type ReadMessage } from './room-read-sources.js';
import type {
  MemberRoomMatch,
  MemberRoomSummary,
  RoomDetail,
} from '../manage/room-member-directory.js';
import { projectDetail } from './room-detail-projection.js';
import type { RoomService } from '../room-service.js';
import { dorkReferenceOrNull } from '@dorkos/shared/dork-ref';
import { sanitizeIdentity } from '@dorkos/shared/untrusted-text';
import { projectEntry } from './room-entry-projection.js';

/**
 * Pass on to the caller's turn the sources of what a room read returned, and project it.
 *
 * @param rooms - The rooms service.
 * @param caller - The verified call.
 * @param roomId - The room read.
 * @param entries - What the read returned.
 */
export function projectRead(
  rooms: RoomService,
  caller: CallerTurn,
  roomId: string,
  entries: readonly RoomEntry[]
): Record<string, unknown>[] {
  markIfOutside(
    rooms,
    caller,
    entries.map((entry) => ({ roomId, entry }))
  );
  return entries.map((entry) => projectEntry(rooms, entry, caller.identity?.agentPath));
}

/**
 * Pass on to the caller's turn the sources of what a search across rooms returned, each hit judged
 * by its own room, and project each match with the room it came from.
 *
 * @param rooms - The rooms service.
 * @param caller - The verified call.
 * @param matches - What the search returned.
 */
export function projectMemberMatches(
  rooms: RoomService,
  caller: CallerTurn,
  matches: readonly MemberRoomMatch[]
): Record<string, unknown>[] {
  markIfOutside(rooms, caller, matches);
  return matches.map((match) => ({
    roomId: match.roomId,
    room: sanitizeIdentity(match.name),
    ...projectEntry(rooms, match.entry, caller.identity?.agentPath),
  }));
}

/**
 * Pass on to the caller's turn the sources of what a read returned (spec `fewer-asks` §8.2.1,
 * `room-read-sources.ts`): nothing for the team's own words in a team-only room.
 */
function markIfOutside(rooms: RoomService, caller: CallerTurn, read: readonly ReadMessage[]): void {
  if (read.length > 0) markCallerTurnWithSources(caller, roomReadSources(rooms, read), 'rooms');
}

/**
 * Pass on to the caller's turn the sources of what a canvas read returned
 * (`canvas/read-room-canvas.ts`, the room-read rule).
 *
 * @param caller - The verified call.
 * @param sources - The sources of the documents it returned.
 */
export function markCanvasRead(caller: CallerTurn, sources: readonly ReadMarkSource[]): void {
  markCallerTurnWithSources(caller, sources, 'rooms.read_canvas');
}

/** Whether any of these rooms has a member on a bridged chat, or one nobody can resolve. */
function roomsHoldOutsideNames(rooms: RoomService, details: readonly RoomDetail[]): boolean {
  try {
    return details.some((detail) =>
      detail.members.some((member) => isEntryAuthorExternal(rooms.authorRegistry, member.authorId))
    );
  } catch {
    return true;
  }
}

/**
 * Mark the caller's turn when a room it looked up has a bridged member, and project the rooms.
 *
 * @param rooms - The rooms service.
 * @param caller - The verified call.
 * @param details - The rooms returned, in full.
 */
export function projectRoomsRead(
  rooms: RoomService,
  caller: CallerTurn,
  details: readonly RoomDetail[]
): Record<string, unknown>[] {
  // Room names other chats stored: carried, so the reader keeps no arrival time for them.
  if (roomsHoldOutsideNames(rooms, details))
    markCallerTurnOutsider(caller, { kind: 'room', tool: 'rooms' }, { carried: true });
  return details.map((detail) => projectDetail(rooms, detail));
}

/**
 * Mark the caller's turn when a room in its member list has a bridged member, and project the list.
 * A room's name is typed by a person and read by a model, so it goes through the same sanitizer
 * every other label does, and lands on `null` when nothing survives it, as `projectDetail` does.
 * Each row carries its `dork:room:` reference as `ref`, as `projectDetail` does (DOR-5046).
 *
 * @param rooms - The rooms service.
 * @param caller - The verified call.
 * @param viewer - The caller's room viewer.
 * @param listed - The caller's member rooms.
 */
export function projectMemberRoomList(
  rooms: RoomService,
  caller: CallerTurn,
  viewer: RoomViewer,
  listed: readonly MemberRoomSummary[]
): Record<string, unknown>[] {
  let outside: boolean;
  try {
    outside = roomsHoldOutsideNames(
      rooms,
      listed.map((room) => rooms.describeRoom(room.roomId, viewer))
    );
  } catch {
    outside = true;
  }
  if (outside) markCallerTurnOutsider(caller, { kind: 'room', tool: 'rooms' }, { carried: true });
  return listed.map((room) => ({
    roomId: room.roomId,
    ref: dorkReferenceOrNull('room', room.roomId),
    kind: room.kind,
    name: sanitizeIdentity(room.name) ?? null,
    joined: room.joinedAt,
    lastActivity: room.lastActivityAt,
  }));
}
