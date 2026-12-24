/**
 * A room's JSON reads on the capability mount (DOR-4978): the room list, the
 * threads across rooms, one room with its roster, a page of its entries, and
 * where its agents work. Each was a hand route in `routes/rooms.ts` and answers
 * every caller what that route did.
 *
 * Every one takes the room routes' own caller (`http.roomCaller`), so a person,
 * an agent's seat, a key and an outsider are resolved by the same resolver at a
 * read, and a room refusal answers in the room routes' own status, code and
 * sentence. The three that parsed their query before they asked who was calling
 * (the list, the threads, the entries) declare `'after-input'`, so a request
 * wrong both ways keeps the route's `400`. None has an MCP surface: an agent
 * reads its rooms through the room tools (`room-capabilities.ts`).
 *
 * @module services/rooms/doors/room-read-doors
 */
import { z } from 'zod';
import {
  ListRoomEntriesQuerySchema,
  ListRoomsQuerySchema,
  ListThreadsQuerySchema,
  RoomEntryListResponseSchema,
  RoomListResponseSchema,
  RoomSessionsResponseSchema,
  RoomWithRosterSchema,
  ThreadListResponseSchema,
  type ListRoomsQuery,
  type RoomListResponse,
} from '@dorkos/shared/room-schemas';
import {
  defineCapability,
  ownRefusals,
  type CapabilityDeps,
} from '../../core/capabilities/capability-definition.js';
import type { RoomViewer } from '../../core/member-checks/member-gate.js';
import { RoomError } from '../room-errors.js';
import { requireRoomDeps } from '../service/room-capability-answers.js';
import { roomCallerOf } from './room-door-caller.js';

declare module '../../core/capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /**
     * The room list with every other community's half (`GET /api/rooms`), handed in at boot
     * so the rooms domain imports nothing from the communities one.
     */
    roomListDeps?: {
      /** The caller's rooms, and a warning for every community that could not contribute. */
      list(viewer: RoomViewer, query: ListRoomsQuery): Promise<RoomListResponse>;
    };
  }
}

/** The room list, read through the boot-wired community port. */
function requireRoomList(deps: CapabilityDeps): NonNullable<CapabilityDeps['roomListDeps']> {
  if (!deps.roomListDeps) throw new Error('rooms.list_rooms invoked without roomListDeps.');
  return deps.roomListDeps;
}

/** `:id` on every read here: the room, by its id. */
const roomId = z.string().describe('The room, by its id.');

/** GET /api/rooms/{id}'s own refusal, word for word. */
const readRoomRefusals = ownRefusals({
  ROOM_NOT_FOUND: {
    status: 404,
    code: 'room_not_found',
    detail: 'No such room.',
    when: 'no such room, or the caller may not see it (an agent sees only its own rooms)',
  },
});

/** The room reads, composed beside the rooms domain wherever it is. */
export const roomReadDoors = [
  defineCapability({
    id: 'rooms.list_rooms',
    title: 'List rooms visible to the caller',
    description:
      'A human sees every room; an agent presenting a valid `X-DorkOS-Agent` sees only rooms it belongs to, and one presenting a token this machine cannot verify is refused with 401 rather than shown the operator’s list. `unreadCount` is null for a room the caller is not a member of, and `participants` is null for anything that is not a direct message.',
    tier: 'observe',
    area: null,
    areaNote: 'reading',
    input: ListRoomsQuerySchema,
    output: RoomListResponseSchema,
    surfaces: { http: { method: 'get', path: '/api/rooms', roomCaller: 'after-input' } },
    httpErrors: { 400: { description: 'Validation error.' } },
    invoke: async (deps, input, context) =>
      requireRoomList(deps).list(roomCallerOf(context, 'rooms.list_rooms').viewer(), input),
  }),
  defineCapability({
    id: 'rooms.list_threads',
    title: 'List threads the caller takes part in, across every room',
    description:
      "Every thread the caller started or replied in, newest activity first, with the room it lives in, an excerpt of its opening message, its reply count and how many of those replies are above the caller's read cursor. Participation selects a thread and the room's roster permits it: the caller wrote the root or one of the replies, AND is on that room's roster today, so a room they have been removed from contributes no threads at all. There is no follow list and nothing here is stored; the list is derived from the room log on every read. `unreadCount` shares the room's single `(member, room)` cursor, so opening a room clears its threads' counts along with its own.",
    tier: 'observe',
    area: null,
    areaNote: 'reading',
    input: ListThreadsQuerySchema,
    output: ThreadListResponseSchema,
    surfaces: { http: { method: 'get', path: '/api/rooms/threads', roomCaller: 'after-input' } },
    httpErrors: { 400: { description: 'Validation error.' } },
    invoke: async (deps, input, context) => ({
      threads: requireRoomDeps(deps).listThreads(
        roomCallerOf(context, 'rooms.list_threads').viewer(),
        input.limit
      ),
    }),
  }),
  defineCapability({
    id: 'rooms.read_room',
    title: 'Get one room with its roster',
    description: 'One room and its members. Answers 404 unless the caller is a member.',
    tier: 'observe',
    area: null,
    areaNote: 'reading',
    input: z.object({ roomId }),
    output: RoomWithRosterSchema,
    surfaces: {
      http: { method: 'get', path: '/api/rooms/{id}', params: { id: 'roomId' }, roomCaller: true },
    },
    httpErrors: readRoomRefusals.httpErrors,
    invoke: async (deps, input, context) => {
      const caller = roomCallerOf(context, 'rooms.read_room');
      const room = requireRoomDeps(deps).getRoom(input.roomId, caller.viewer());
      if (!room) throw readRoomRefusals.refuse('ROOM_NOT_FOUND');
      return room;
    },
  }),
  defineCapability({
    id: 'rooms.list_agent_chats',
    title: "Where each of a room's agents does its work",
    description:
      'One `authorId → sessionId` pair per agent that has answered in this room, and nothing else: no content, no working directory, no status. It exists so a DorkOS client can turn "Meeting Notes is working on it" into a link you can follow. A room the caller cannot see answers 404, exactly as reading the room does. **Only a person may ask**: a caller whose `X-DorkOS-Agent` token resolves to a live agent is refused 403 `person_only`, and one whose token does not resolve is refused 401 before the room is looked up at all. A revoked agent is still an agent.',
    tier: 'observe',
    area: null,
    areaNote: 'reading',
    input: z.object({ roomId }),
    output: RoomSessionsResponseSchema,
    surfaces: {
      http: {
        method: 'get',
        path: '/api/rooms/{id}/sessions',
        params: { id: 'roomId' },
        roomCaller: true,
      },
    },
    httpErrors: {
      403: { description: '`person_only`: the caller presented an agent identity.' },
      404: { description: '`room_not_found`: no such room, or the caller may not see it.' },
    },
    invoke: async (deps, input, context) => {
      const caller = roomCallerOf(context, 'rooms.list_agent_chats');
      // Visibility first, whoever is asking, so an agent probing room ids gets the 404 a person
      // gets; the 403 is left for the one case honestly about the caller: a member that is not a
      // person.
      const bindings = requireRoomDeps(deps).listRoomSessions(input.roomId, caller.viewer());
      if (caller.author.kind !== 'human') {
        throw new RoomError('PEOPLE_ONLY', "Only a person can see where a room's work runs.");
      }
      return { bindings };
    },
  }),
  defineCapability({
    id: 'rooms.list_entries',
    title: 'Read a page of room history',
    description:
      'Oldest-first within the page. Page backwards with `before=<seq>`. The room log is never trimmed, so any page remains readable. **The page is self-describing about threads**: a reply is only legible as a reply while the entry heading its thread is loaded beside it, so `threadRoots` carries the roots this page replies to that the page itself does not hold. They are context, never part of the page: each sits below the oldest entry in `entries`, which is where a `before=` cursor is read from.',
    tier: 'observe',
    area: null,
    areaNote: 'reading',
    input: ListRoomEntriesQuerySchema.extend({ roomId }),
    output: RoomEntryListResponseSchema,
    surfaces: {
      http: {
        method: 'get',
        path: '/api/rooms/{id}/entries',
        params: { id: 'roomId' },
        roomCaller: 'after-input',
      },
    },
    httpErrors: {
      400: { description: 'Validation error.' },
      404: { description: '`room_not_found`: no such room, or the caller may not see it.' },
    },
    invoke: async (deps, input, context) => {
      const { roomId: id, ...page } = input;
      return requireRoomDeps(deps).listEntryPage(
        id,
        roomCallerOf(context, 'rooms.list_entries').viewer(),
        page
      );
    },
  }),
];
