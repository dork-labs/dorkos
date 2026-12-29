/**
 * The holds a marked turn's room writes get when they reach anyone outside the team (spec
 * `fewer-asks` §8.1, the room-write census): `control_ui`'s canvas verbs, an event or a state
 * change on a document's channel, a merge, and a new title or topic, in a room with someone
 * outside the team in it; and a room opened with, or a member added who is, outside the team.
 * `post_to_room`'s own hold is the rooms domain's. Each asks a person first, or is
 * refused when nobody can answer, through the permission gate's marked-turn path, the same as
 * `post_to_room`. A team-only room, a session's own canvas and a clean turn are not held.
 *
 * Wired here, not in `services/`, because the checks read four domains: the rooms, the canvas,
 * the window seat and the owner-made record.
 *
 * @module startup/steps/capability-wiring/room-write-holds
 */
import type { PermissionAreaId } from '@dorkos/shared/permissions';
import { UiCommandSchema } from '@dorkos/shared/schemas';
import { registerMarkedHoldByInput } from '../../../services/core/capabilities/pre-gate-refusals.js';
import { CANVAS_VERBS, parseScope } from '../../../services/canvas/index.js';
import { ownerMadeRecord } from '../../../services/core/owner-made.js';
import { getRoomService, type RoomService } from '../../../services/rooms/index.js';
import { isTeamAuthor } from '../../../services/rooms/handoff/seat-stand-in.js';
import { resolveHandles } from '../../../services/rooms/service/room-capability-answers.js';
import { uiTurnFacts } from '../../../services/session/browser-seat/ui-turn-facts.js';

/** What the holds read: the rooms, who the owner made, and where a document or a turn is. */
interface RoomWriteHoldPorts {
  /** The rooms, read at each call; a throw holds. */
  rooms: () => RoomService;
  /** Whether the owner made an agent, by its id. */
  isOwnerMadeAgent: (agentId: string) => boolean;
  /** The scope string a document's channel lives under, or `undefined` for no channel. */
  channelScope: (documentId: string) => string | undefined;
  /** The room a chat's current turn answers in, or `undefined` outside a room turn. */
  roomTurnOf: (sessionId: string) => string | undefined;
}

/** Every card these holds raise is filed under Rooms. */
const AREA: PermissionAreaId = 'rooms';

/** A field off an unknown input, or `undefined`. */
function field(input: unknown, name: string): unknown {
  return typeof input === 'object' && input !== null
    ? (input as Record<string, unknown>)[name]
    : undefined;
}

/**
 * Register the holds. Idempotent: a second call replaces the first.
 *
 * @param ports - What the holds read; by default the running server's rooms, window seat and
 *   owner-made record, and no channel lookup, which holds every channel write.
 */
export function registerRoomWriteHolds(ports: Partial<RoomWriteHoldPorts> = {}): void {
  const rooms = ports.rooms ?? getRoomService;
  const isOwnerMadeAgent =
    ports.isOwnerMadeAgent ?? ((agentId) => ownerMadeRecord()?.isOwnerMade(agentId) === true);
  const roomTurnOf =
    ports.roomTurnOf ?? ((sessionId) => uiTurnFacts.read(sessionId).roomTurn?.roomId);
  const holdRoom = (roomId: string) => (rooms().teamForReads(roomId) ? undefined : AREA);
  const holdNamedRoom = (input: unknown) => {
    const roomId = field(input, 'roomId');
    return typeof roomId === 'string' ? holdRoom(roomId) : AREA;
  };

  // A merge into the room's files, which a guest can read, and a new title or topic. A lead
  // change alone carries no words.
  registerMarkedHoldByInput('rooms.merge', AREA, holdNamedRoom);
  registerMarkedHoldByInput('rooms.update', AREA, (input) =>
    field(input, 'title') === undefined && field(input, 'topic') === undefined
      ? undefined
      : holdNamedRoom(input)
  );
  // A post or a reply on the app's own paths. These calls carry no verified chat, so the room
  // alone decides: `post_to_room`'s own-room and hand-off cases don't apply, and a `sessionId`
  // in the body is the caller's claim, never read here.
  registerMarkedHoldByInput('rooms.post_message', AREA, holdNamedRoom);
  registerMarkedHoldByInput('rooms.reply_in_thread', AREA, holdNamedRoom);
  // A document put on a room's canvas, or new content for one, on the app's own paths, as
  // `control_ui` does it below. A pin or a place in the order carries no words.
  registerMarkedHoldByInput('rooms.open_canvas_document', AREA, holdNamedRoom);
  registerMarkedHoldByInput('rooms.change_canvas_document', AREA, (input) =>
    field(input, 'content') === undefined ? undefined : holdNamedRoom(input)
  );

  // Someone outside the team brought into a room reads its words from then on, so opening a room
  // with them, or adding them, asks first. A name nobody can resolve holds too.
  const isTeam = (member: string) => {
    const { resolved, unknown } = resolveHandles(rooms(), [member]);
    return unknown.length === 0 && resolved.every((a) => isTeamAuthor(a, isOwnerMadeAgent));
  };
  const allAre = (names: unknown, isTeamName: (name: string) => boolean) =>
    Array.isArray(names) && names.every((name) => typeof name === 'string' && isTeamName(name));
  const holdMembers = (members: unknown) => (allAre(members, isTeam) ? undefined : AREA);
  registerMarkedHoldByInput('rooms.create', AREA, (input) =>
    holdMembers(field(input, 'members') ?? [])
  );
  registerMarkedHoldByInput('rooms.add_members', AREA, (input) =>
    holdMembers(field(input, 'members'))
  );
  // The app's path names members by author id and agents by folder, so neither goes through the
  // handle lookup. An id or a folder with no author behind it holds.
  const isTeamId = (id: string) => {
    const author = rooms().authorRegistry.getById(id);
    return author !== null && isTeamAuthor(author, isOwnerMadeAgent);
  };
  const isTeamFolder = (agentPath: string) => {
    const authors = rooms().authorRegistry.agentRowsAt(agentPath);
    return authors.length > 0 && authors.every((a) => isTeamAuthor(a, isOwnerMadeAgent));
  };
  registerMarkedHoldByInput('rooms.open', AREA, (input) =>
    allAre(field(input, 'members') ?? [], isTeamId) &&
    allAre(field(input, 'agentPaths') ?? [], isTeamFolder)
      ? undefined
      : AREA
  );

  // A document's event or state lands where its channel lives, whatever room the call names:
  // a session's canvas is seen only in the app, a room's is judged by who is in it, else it holds.
  const holdChannelWrite = (input: unknown) => {
    const documentId = field(input, 'documentId');
    if (typeof documentId !== 'string' || ports.channelScope === undefined) return AREA;
    const scope = ports.channelScope(documentId);
    if (scope === undefined) return AREA;
    const parsed = parseScope(scope);
    if (parsed.kind === 'session') return undefined;
    return parsed.kind === 'room' ? holdRoom(parsed.id) : AREA;
  };
  registerMarkedHoldByInput('ui.send_canvas_event', AREA, holdChannelWrite);
  registerMarkedHoldByInput('ui.patch_canvas_state', AREA, holdChannelWrite);

  // A canvas verb lands in the room it names, else in the room the turn answers in, else on the
  // chat's own canvas. Closing a document carries no words; every other canvas verb does, and a
  // file or picture it shows is copied into the room. Other actions never reach a room.
  registerMarkedHoldByInput('ui.control', AREA, (input, caller) => {
    const parsed = UiCommandSchema.safeParse(input);
    // A command that can't be read can't be judged, so it holds.
    if (!parsed.success) return AREA;
    const command = parsed.data;
    if (!CANVAS_VERBS.has(command.action) || command.action === 'close_canvas') return undefined;
    const target = 'target' in command ? command.target?.roomId : undefined;
    const roomId =
      target ?? (caller.sessionId === undefined ? undefined : roomTurnOf(caller.sessionId));
    return roomId === undefined ? undefined : holdRoom(roomId);
  });
}
