/**
 * Opening a room, changing it, and who sits in it, as capabilities the mount serves on the paths
 * the app always used (DOR-4978):
 *
 * | Capability                  | Path                                              |
 * | --------------------------- | ------------------------------------------------- |
 * | `rooms.open`                | `POST /api/rooms`                                 |
 * | `rooms.change_settings`     | `PATCH /api/rooms/{id}`                           |
 * | `rooms.seat_member`         | `POST /api/rooms/{id}/members`                    |
 * | `rooms.set_member_response` | `PATCH /api/rooms/{id}/members/{authorId}`        |
 * | `rooms.move_seat`           | `POST /api/rooms/{id}/members/{authorId}/reseat`  |
 * | `rooms.rename_author`       | `PATCH /api/rooms/authors/{authorId}/handle`      |
 *
 * **Who may** is the room service's answer, asked with the room routes' own caller after the
 * input was read (`http.roomCaller: 'after-input'`), so a bad body answers `400` before anything
 * is said about the caller, and a room the caller cannot see answers `404` before any `403`.
 * Only opening a room is open to an agent; everything else is the owner's.
 *
 * **From the network** (`network: 'handler-rules'`) a signed-in person reaches them. The one rule
 * of its own: another member's handle changes only over an encrypted connection when the member
 * is an agent (`no-plain-agent-rename`, `http/hand-routes/network-reach.baseline.json`).
 *
 * An agent's own tools for a room (`create_room`, `update_room`, `add_room_members`) are other
 * capabilities with their own rules, and none of these has a tool.
 *
 * @module server/services/rooms/manage/room-membership-capabilities
 */
import { z } from 'zod';
import {
  AddRoomMemberRequestSchema,
  AuthorRefSchema,
  CreateRoomRequestSchema,
  ReseatSeatRequestSchema,
  RoomRosterEntrySchema,
  RoomWithRosterSchema,
  SetAuthorHandleRequestSchema,
  UpdateMembershipRequestSchema,
  UpdateRoomRequestSchema,
} from '@dorkos/shared/room-schemas';

import {
  CapabilityToolError,
  defineCapability,
} from '../../core/capabilities/capability-definition.js';
import { roomCallerOf } from '../doors/room-door-caller.js';
import { renameAuthorHandle } from '../handles/rename-author-handle.js';
import { toAuthorRef, tryGetRoomRepoService } from '../index.js';
import { RoomError } from '../room-errors.js';
import { requireRoomDeps } from '../service/room-capability-answers.js';
import { recordedRoomWrite } from './room-control-capabilities.js';

/** What every one shares: no permission area, and reached from the network as before. */
const CONTROL = {
  tier: 'act',
  area: null,
  areaNote: 'a person’s own rooms; the room decides who may, and refuses an agent itself',
  network: 'handler-rules',
} as const;

const RoomIdField = z.string().min(1).describe('The room, by its id.');
const AuthorIdField = z.string().min(1).describe('The member, by its author id.');

/** The refusals the room routes always documented. */
const BAD_INPUT = { description: 'The body is not one this accepts (`invalid_request`).' };
const NO_ROOM = {
  description: '`room_not_found`: no such room, or the caller isn’t on its roster.',
};
const OWNER_ONLY = {
  description: '`operator_only`: only the person who owns this install may do this.',
};

/** What a person reads when renaming an agent over a connection others on the network can read. */
const NEEDS_SECURE_CONNECTION = 'Renaming an agent needs a secure connection.';

/** `rooms.open`: open a channel or a DM. */
const openCapability = defineCapability({
  ...CONTROL,
  id: 'rooms.open',
  title: 'Open a channel or a DM',
  areaNote: 'opening a room; whoever opens it is in it, and an agent may bring no other agent',
  description:
    'The room and its first members are written together, any agent named by `agentPaths` ' +
    'included, so a failed one leaves no room behind. **A DM is opened once for its members**: ' +
    'when a direct message already holds exactly these authors (the creator included), that room ' +
    'comes back instead, un-archived first if it was archived, with its own title and its place ' +
    'in the list. The status tells the two apart: **201** for a new room, **200** for one that ' +
    'was already there. The body is the same either way. A channel a person opens starts with ' +
    'its own files when room files are on.',
  input: CreateRoomRequestSchema,
  output: RoomWithRosterSchema,
  approvalDisplayFields: ['kind', 'title', 'members', 'agentPaths'],
  surfaces: {
    http: {
      method: 'post',
      path: '/api/rooms',
      success: 201,
      successes: [200],
      roomCaller: 'after-input',
    },
  },
  httpErrors: {
    400: BAD_INPUT,
    403: { description: 'An agent tried to bring a second agent into the room.' },
    409: { description: 'A live channel already holds that name.' },
  },
  invoke: async (deps, input, context) => {
    const rooms = requireRoomDeps(deps);
    const caller = roomCallerOf(context, 'rooms.open');
    const { created, ...room } = rooms.createRoom(input, caller.viewer());
    return recordedRoomWrite(
      deps.roomControlAudit,
      {
        action: 'rooms.opened',
        operation: 'create',
        roomId: room.id,
        summary: created ? 'Opened a room' : 'Opened a direct message that was already there',
      },
      async () => {
        // Only a room this call made gets files, and never at the price of the room.
        if (created) await tryGetRoomRepoService()?.setUpForNewRoom(room.id, caller.viewer());
        else context.httpAnswer?.status(200);
        return room;
      }
    );
  },
});

/** `rooms.change_settings`: a room's title, topic, lead, limits and whether it is put away. */
const changeSettingsCapability = defineCapability({
  ...CONTROL,
  id: 'rooms.change_settings',
  title: 'Change a room',
  description:
    'Change a room’s title, topic, lead, automatic-reply limits, or whether it is archived. ' +
    'Archiving a channel frees its name; bringing it back takes the name again, and is refused ' +
    'when another channel has it by then. A limit sent as `null` goes back to the usual one; ' +
    'left out, it stays as it is. Only the owner.',
  input: UpdateRoomRequestSchema.extend({ roomId: RoomIdField }),
  output: RoomWithRosterSchema,
  surfaces: {
    http: {
      method: 'patch',
      path: '/api/rooms/{id}',
      params: { id: 'roomId' },
      roomCaller: 'after-input',
    },
  },
  httpErrors: {
    400: BAD_INPUT,
    403: OWNER_ONLY,
    404: NO_ROOM,
    409: {
      description:
        'Another live channel holds the name, or `deliverNotices` was sent for a room with no chat app linked to it.',
    },
  },
  invoke: (deps, { roomId, ...patch }, context) => {
    const rooms = requireRoomDeps(deps);
    const caller = roomCallerOf(context, 'rooms.change_settings');
    return recordedRoomWrite(
      deps.roomControlAudit,
      {
        action: 'rooms.settings_changed',
        operation: 'modify',
        roomId,
        summary: 'Changed a room',
      },
      () => rooms.updateRoom(roomId, caller.viewer(), patch)
    );
  },
});

/** `rooms.seat_member`: add somebody to a room. */
const seatMemberCapability = defineCapability({
  ...CONTROL,
  id: 'rooms.seat_member',
  title: 'Add a member to a room',
  description:
    'Add somebody by `authorId`, or an agent by `agentPath`, even one that has never been in a ' +
    'room. Left out, `responseMode` follows the kind of room. Only the owner.',
  input: AddRoomMemberRequestSchema.safeExtend({ roomId: RoomIdField }),
  output: RoomRosterEntrySchema,
  surfaces: {
    http: {
      method: 'post',
      path: '/api/rooms/{id}/members',
      params: { id: 'roomId' },
      success: 201,
      roomCaller: 'after-input',
    },
  },
  httpErrors: {
    400: BAD_INPUT,
    403: OWNER_ONLY,
    404: { description: 'No such room, no such author, or no agent registered at that path.' },
  },
  invoke: (deps, { roomId, ...member }, context) => {
    const rooms = requireRoomDeps(deps);
    const caller = roomCallerOf(context, 'rooms.seat_member');
    return recordedRoomWrite(
      deps.roomControlAudit,
      {
        action: 'rooms.member_added',
        operation: 'create',
        roomId,
        ...(member.authorId !== undefined ? { authorId: member.authorId } : {}),
        summary: 'Added a member to a room',
      },
      () => rooms.addMember(roomId, caller.viewer(), member)
    );
  },
});

/** `rooms.set_member_response`: when an agent answers here without being named. */
const setMemberResponseCapability = defineCapability({
  ...CONTROL,
  id: 'rooms.set_member_response',
  title: 'Change when a member answers',
  description:
    'Set one member’s `responseMode` in this room: when an agent answers without being ' +
    'named. Only the owner.',
  input: UpdateMembershipRequestSchema.extend({ roomId: RoomIdField, authorId: AuthorIdField }),
  output: RoomRosterEntrySchema,
  surfaces: {
    http: {
      method: 'patch',
      path: '/api/rooms/{id}/members/{authorId}',
      params: { id: 'roomId', authorId: 'authorId' },
      roomCaller: 'after-input',
    },
  },
  httpErrors: { 400: BAD_INPUT, 403: OWNER_ONLY, 404: NO_ROOM },
  invoke: (deps, { roomId, authorId, responseMode }, context) => {
    const rooms = requireRoomDeps(deps);
    const caller = roomCallerOf(context, 'rooms.set_member_response');
    return recordedRoomWrite(
      deps.roomControlAudit,
      {
        action: 'rooms.member_response_changed',
        operation: 'modify',
        roomId,
        authorId,
        summary: 'Changed when a member answers in a room',
      },
      () => rooms.updateMembership(roomId, caller.viewer(), authorId, responseMode)
    );
  },
});

/** `rooms.move_seat`: the "Continue on another account" picker's move. */
const moveSeatCapability = defineCapability({
  ...CONTROL,
  id: 'rooms.move_seat',
  title: 'Continue an agent on another account',
  description:
    'Move an agent’s seat in a room or DM to another account, or to the one with the most ' +
    'usage left when none is named. Its next turn starts fresh there, with a summary of where ' +
    'it was. The room gets one line saying so. Only a person: an agent moves its own seat with ' +
    'its own tool (`rooms.reseat`).',
  input: ReseatSeatRequestSchema.extend({ roomId: RoomIdField, authorId: AuthorIdField }),
  output: z.object({ sessionId: z.string().describe('The seat’s new chat.') }),
  surfaces: {
    http: {
      method: 'post',
      path: '/api/rooms/{id}/members/{authorId}/reseat',
      params: { id: 'roomId', authorId: 'authorId' },
      roomCaller: 'after-input',
    },
  },
  httpErrors: {
    400: BAD_INPUT,
    403: { description: 'The caller is not a person.' },
    404: { description: 'No such room, or no such agent on its roster.' },
    409: { description: 'The seat can’t move there now; the answer says why.' },
  },
  invoke: (deps, { roomId, authorId, account }, context) => {
    const rooms = requireRoomDeps(deps);
    const caller = roomCallerOf(context, 'rooms.move_seat');
    return recordedRoomWrite(
      deps.roomControlAudit,
      {
        action: 'rooms.seat_moved',
        operation: 'modify',
        roomId,
        authorId,
        summary: 'Moved an agent’s seat to another account',
      },
      () =>
        rooms.reseatAgent(
          roomId,
          authorId,
          caller.viewer(),
          account !== undefined ? { accountId: account } : {}
        )
    );
  },
});

/** `rooms.rename_author`: set or clear somebody's handle. */
const renameAuthorCapability = defineCapability({
  ...CONTROL,
  id: 'rooms.rename_author',
  title: 'Change a handle',
  areaNote: 'a person’s choice; an agent is refused, and has no tool for it',
  description:
    'A handle is what somebody types after an `@` to reach one author: lowercase, 2 to 32 ' +
    'characters of `[a-z0-9._-]`, starting and ending with a letter or number, and unique on ' +
    'this install. The server tidies what it is given, and an empty string clears the handle. A ' +
    'handle somebody gave up stays theirs to take back, and nobody else’s. **Only a person**, ' +
    'and there is no tool for it: an agent could otherwise rename itself without end.',
  input: SetAuthorHandleRequestSchema.extend({ authorId: AuthorIdField }),
  output: AuthorRefSchema,
  surfaces: {
    http: {
      method: 'patch',
      path: '/api/rooms/authors/{authorId}/handle',
      params: { authorId: 'authorId' },
      roomCaller: 'after-input',
      callerFacts: ['connectionEncrypted'],
    },
  },
  httpErrors: {
    400: { description: 'The handle is not one that can be used (`invalid_handle`).' },
    403: {
      description:
        'An agent tried to change a handle (`operator_only`), or a person renamed an agent from ' +
        'the network over plain `http` (`not_from_network`).',
      says: {
        RENAME_NEEDS_SECURE_CONNECTION: {
          code: 'not_from_network',
          detail: NEEDS_SECURE_CONNECTION,
        },
      },
    },
    404: { description: 'No author carries that id (`not_found`).' },
    409: {
      description:
        'Somebody has the handle (`handle_taken`), it is kept for somebody or is one of ' +
        '`everyone`, `here`, `channel` and `room` (`handle_reserved`), or it reads like one of ' +
        'those (`handle_lookalike`).',
    },
  },
  invoke: async (deps, { authorId, handle }, context) => {
    const rooms = requireRoomDeps(deps);
    const caller = roomCallerOf(context, 'rooms.rename_author');
    if (caller.author.kind !== 'human') {
      throw new RoomError('OPERATOR_ONLY', 'Only a person can change a handle.');
    }
    const target = rooms.authorRegistry.getById(authorId);
    const request = context.request;
    // An answer nobody could give is "from the network, in the clear".
    const readable =
      (request?.fromNetwork ?? true) && request?.callerFacts?.connectionEncrypted !== true;
    if (target && target.kind !== 'human' && readable) {
      throw new CapabilityToolError({
        code: 'RENAME_NEEDS_SECURE_CONNECTION',
        error: NEEDS_SECURE_CONNECTION,
      });
    }
    return toAuthorRef(renameAuthorHandle(rooms, caller.author.id, authorId, handle));
  },
});

/** Opening a room, changing it, and who sits in it, appended to the rooms domain. */
export const roomMembershipCapabilities = [
  openCapability,
  changeSettingsCapability,
  seatMemberCapability,
  setMemberResponseCapability,
  moveSeatCapability,
  renameAuthorCapability,
];
