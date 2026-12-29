/**
 * The rooms of a space, as the capabilities the mount serves on `/api/communities` (DOR-4978): which
 * there are, their history and roster, posting, joining, leaving, and where the owner last read.
 * Each goes through the owner's own verified connection and acts as the owner, never as an agent.
 *
 * @module services/communities/doors/space-room-capabilities
 */
import { z } from 'zod';
import type { CommunityCursor } from '@dorkos/shared/community-adapter';
import {
  RemoteCommunityHistoryResponseSchema,
  RemoteCommunityMembersResponseSchema,
  RemoteCommunityPostRequestSchema,
  RemoteCommunityPostResponseSchema,
  RemoteCommunityReadCursorSchema,
  RemoteCommunityRoomResponseSchema,
  RemoteCommunityRoomsResponseSchema,
} from '@dorkos/shared/community-views';

import { defineCapability } from '../../core/capabilities/capability-definition.js';
import { RemoteConnectionAuthorizationError } from '../remote/connection-store.js';
import { getRemoteCommunityAdapter } from '../remote/state.js';
import { remoteEntry, remoteRoom } from './remote-views.js';
import { verifiedConnection } from './space-access.js';
import {
  OWNER_NOTE,
  OWNER_ONLY,
  SPACE_ERRORS,
  spaceDoor,
  spaceNotFound,
  spaceRefField,
  spaceRoomIdField,
  spaceTargetOf,
  withSpaceProblems,
} from './space-doors.js';

/** Said about a room the space does not have, or does not show the owner. */
const ROOM_MISSING = 'That room isn’t in this space.';

/** What names one room: the space and the room's id there. */
const roomInput = z.object({ ref: spaceRefField, roomId: spaceRoomIdField });

/** The path fields every one-room door fills. */
const ROOM_PARAMS = { ref: 'ref', roomId: 'roomId' } as const;

/** A query field that is read once: sent twice, it is ignored, never refused. */
const readOnce = () => z.string().optional().catch(undefined).openapi({ type: 'string' });

/** A space's rooms and the owner's place in them, part of the `spaces` domain. */
export const spaceRoomCapabilities = [
  defineCapability({
    id: 'spaces.list_rooms',
    title: 'List the rooms in a space',
    description:
      'Every room the owner can see in the space, with what they may do in each: read, post, ' +
      'and whether they have joined. Read live from the space each time; not paged.' +
      OWNER_ONLY,
    tier: 'observe',
    area: null,
    areaNote: OWNER_NOTE,
    input: z.object({ ref: spaceRefField }),
    output: RemoteCommunityRoomsResponseSchema,
    surfaces: { http: { ...spaceDoor('get', '/rooms'), params: { ref: 'ref' } } },
    httpErrors: SPACE_ERRORS,
    invoke: async (_deps, input, context) => {
      const { owner, ref } = spaceTargetOf(context.personBar, input.ref);
      return withSpaceProblems(async () => {
        const connection = await verifiedConnection(ref, owner, 'read');
        const adapter = getRemoteCommunityAdapter(ref, owner);
        const connected = await adapter.connect();
        if (connected.status === 'unauthorized') throw new RemoteConnectionAuthorizationError();
        if (connected.status !== 'connected') throw new Error('Space unavailable');
        const rooms = (await adapter.listRooms()).map((room) =>
          remoteRoom(room, connection.remoteCommunityId, connection.access!)
        );
        return RemoteCommunityRoomsResponseSchema.parse({ community: ref, rooms, stale: false });
      });
    },
  }),
  defineCapability({
    id: 'spaces.get_room',
    title: 'Get one room in a space',
    description: 'One room, with what the owner may do in it.' + OWNER_ONLY,
    tier: 'observe',
    area: null,
    areaNote: OWNER_NOTE,
    input: roomInput,
    output: RemoteCommunityRoomResponseSchema,
    surfaces: { http: { ...spaceDoor('get', '/rooms/{roomId}'), params: ROOM_PARAMS } },
    httpErrors: SPACE_ERRORS,
    invoke: async (_deps, input, context) => {
      const { owner, ref } = spaceTargetOf(context.personBar, input.ref);
      return withSpaceProblems(async () => {
        const connection = await verifiedConnection(ref, owner, 'read');
        const room = await getRemoteCommunityAdapter(ref, owner).getRoom(input.roomId);
        if (!room) throw spaceNotFound(ROOM_MISSING);
        return RemoteCommunityRoomResponseSchema.parse({
          room: remoteRoom(room, connection.remoteCommunityId, connection.access!),
        });
      });
    },
  }),
  defineCapability({
    id: 'spaces.list_entries',
    title: 'Read a room’s history in a space',
    description:
      'Confirmed messages, oldest first in the order the space gave them, up to `limit`. Pass ' +
      '`nextCursor` back as `cursor` for the next page; it is `null` on the last. `threadRootId` ' +
      'reads one thread instead.' +
      OWNER_ONLY,
    tier: 'observe',
    area: null,
    areaNote: OWNER_NOTE,
    input: roomInput.extend({
      cursor: readOnce().describe('The `nextCursor` of the page before.'),
      limit: z.coerce
        .number()
        .int()
        .min(1)
        .max(100)
        .optional()
        .describe('How many messages, 1 to 100. 100 when left out.'),
      threadRootId: readOnce().describe('The message whose thread to read.'),
    }),
    output: RemoteCommunityHistoryResponseSchema,
    surfaces: {
      http: {
        ...spaceDoor('get', '/rooms/{roomId}/entries'),
        params: ROOM_PARAMS,
        inputRefusal: { detail: 'Use a history limit from 1 through 100.' },
      },
    },
    httpErrors: SPACE_ERRORS,
    invoke: async (_deps, input, context) => {
      const { owner, ref } = spaceTargetOf(context.personBar, input.ref);
      const { roomId, cursor, limit = 100, threadRootId } = input;
      return withSpaceProblems(async () => {
        await verifiedConnection(ref, owner, 'read');
        const page = await getRemoteCommunityAdapter(ref, owner).listEntriesWithThreadRoot(roomId, {
          cursor: cursor as CommunityCursor | undefined,
          limit,
          thread: threadRootId,
        });
        const entries = page.entries.map((entry) => remoteEntry(entry, owner));
        return RemoteCommunityHistoryResponseSchema.parse({
          community: ref,
          roomId,
          entries,
          nextCursor: page.nextCursor,
          lastRemoteSeq: entries.at(-1)?.remoteSeq ?? 0,
          stale: false,
        });
      });
    },
  }),
  defineCapability({
    id: 'spaces.post_message',
    title: 'Post a message in a room of a space',
    description:
      'Posts as the connected person, never as an agent. Send the same `idempotencyKey` again to ' +
      'retry without posting twice. Answers only once the space confirms the post.' +
      OWNER_ONLY,
    tier: 'act',
    area: null,
    areaNote: OWNER_NOTE,
    network: 'handler-rules',
    personCallsUnrecorded: true,
    input: RemoteCommunityPostRequestSchema.extend(roomInput.shape),
    output: RemoteCommunityPostResponseSchema,
    surfaces: {
      http: {
        ...spaceDoor('post', '/rooms/{roomId}/entries'),
        params: ROOM_PARAMS,
        success: 201,
        inputRefusal: { detail: 'Enter a message with a valid retry key.', issues: true },
      },
    },
    httpErrors: SPACE_ERRORS,
    invoke: async (_deps, { ref: sentRef, roomId, ...message }, context) => {
      const { owner, ref } = spaceTargetOf(context.personBar, sentRef);
      return withSpaceProblems(async () => {
        await verifiedConnection(ref, owner, 'post');
        const entry = await getRemoteCommunityAdapter(ref, owner).postEntry(roomId, message);
        return RemoteCommunityPostResponseSchema.parse({ entry: remoteEntry(entry, owner) });
      });
    },
  }),
  defineCapability({
    id: 'spaces.list_room_members',
    title: 'List who is in a room of a space',
    description:
      'The room’s roster, people and agents, with each agent’s owner. Where the space reports it, ' +
      'an agent’s row also says where it runs and whether it is there. Not paged.' +
      OWNER_ONLY,
    tier: 'observe',
    area: null,
    areaNote: OWNER_NOTE,
    input: roomInput,
    output: RemoteCommunityMembersResponseSchema,
    surfaces: { http: { ...spaceDoor('get', '/rooms/{roomId}/members'), params: ROOM_PARAMS } },
    httpErrors: SPACE_ERRORS,
    invoke: async (_deps, input, context) => {
      const { owner, ref } = spaceTargetOf(context.personBar, input.ref);
      const { roomId } = input;
      return withSpaceProblems(async () => {
        await verifiedConnection(ref, owner, 'read');
        const members = await getRemoteCommunityAdapter(ref, owner).listMembers(roomId);
        return RemoteCommunityMembersResponseSchema.parse({
          community: ref,
          roomId,
          members,
          stale: false,
        });
      });
    },
  }),
  defineCapability({
    id: 'spaces.join_room',
    title: 'Join a room in a space',
    description: 'Joins as the connected person, and answers the room as joined.' + OWNER_ONLY,
    tier: 'act',
    area: null,
    areaNote: OWNER_NOTE,
    network: 'handler-rules',
    input: roomInput,
    output: RemoteCommunityRoomResponseSchema,
    surfaces: { http: { ...spaceDoor('post', '/rooms/{roomId}/membership'), params: ROOM_PARAMS } },
    httpErrors: SPACE_ERRORS,
    invoke: async (_deps, input, context) => {
      const { owner, ref } = spaceTargetOf(context.personBar, input.ref);
      return withSpaceProblems(async () => {
        const connection = await verifiedConnection(ref, owner, 'post');
        const room = await getRemoteCommunityAdapter(ref, owner).joinRoom(input.roomId);
        return RemoteCommunityRoomResponseSchema.parse({
          room: remoteRoom(room, connection.remoteCommunityId, connection.access!),
        });
      });
    },
  }),
  defineCapability({
    id: 'spaces.leave_room',
    title: 'Leave a room in a space',
    description: 'Leaves as the connected person.' + OWNER_ONLY,
    tier: 'act',
    area: null,
    areaNote: OWNER_NOTE,
    network: 'handler-rules',
    input: roomInput,
    output: z.unknown(),
    surfaces: {
      http: {
        ...spaceDoor('delete', '/rooms/{roomId}/membership'),
        params: ROOM_PARAMS,
        success: 204,
      },
    },
    httpErrors: SPACE_ERRORS,
    invoke: async (_deps, input, context) => {
      const { owner, ref } = spaceTargetOf(context.personBar, input.ref);
      return withSpaceProblems(async () => {
        await verifiedConnection(ref, owner, 'post');
        await getRemoteCommunityAdapter(ref, owner).leaveRoom(input.roomId);
        return {};
      });
    },
  }),
  defineCapability({
    id: 'spaces.get_read_cursor',
    title: 'Where you last read in a room of a space',
    description: 'The owner’s own read position in the room, and how much is unread.' + OWNER_ONLY,
    tier: 'observe',
    area: null,
    areaNote: OWNER_NOTE,
    input: roomInput,
    output: RemoteCommunityReadCursorSchema,
    surfaces: { http: { ...spaceDoor('get', '/rooms/{roomId}/read-cursor'), params: ROOM_PARAMS } },
    httpErrors: SPACE_ERRORS,
    invoke: async (_deps, input, context) => {
      const { owner, ref } = spaceTargetOf(context.personBar, input.ref);
      const { roomId } = input;
      return withSpaceProblems(async () => {
        await verifiedConnection(ref, owner, 'read');
        const adapter = getRemoteCommunityAdapter(ref, owner);
        const [cursor, room] = await Promise.all([
          adapter.getReadCursor(roomId),
          adapter.getRoom(roomId),
        ]);
        if (!room) throw spaceNotFound(ROOM_MISSING);
        return RemoteCommunityReadCursorSchema.parse({
          cursor,
          unreadCount: room.unreadCount ?? 0,
        });
      });
    },
  }),
  defineCapability({
    id: 'spaces.set_read_cursor',
    title: 'Mark where you last read in a room of a space',
    description:
      'Saves the owner’s own read position, and answers it with how much is still unread.' +
      OWNER_ONLY,
    tier: 'act',
    area: null,
    areaNote: OWNER_NOTE,
    network: 'handler-rules',
    personCallsUnrecorded: true,
    input: roomInput.extend({
      cursor: z.string().min(1).describe('The cursor of the last message you read.'),
    }),
    output: RemoteCommunityReadCursorSchema,
    surfaces: {
      http: {
        ...spaceDoor('put', '/rooms/{roomId}/read-cursor'),
        params: ROOM_PARAMS,
        inputRefusal: { detail: 'Send the cursor you last read.' },
      },
    },
    httpErrors: SPACE_ERRORS,
    invoke: async (_deps, input, context) => {
      const { owner, ref } = spaceTargetOf(context.personBar, input.ref);
      const { roomId, cursor } = input;
      return withSpaceProblems(async () => {
        await verifiedConnection(ref, owner, 'read');
        const adapter = getRemoteCommunityAdapter(ref, owner);
        await adapter.setReadCursor(roomId, cursor as CommunityCursor);
        const room = await adapter.getRoom(roomId);
        if (!room) throw spaceNotFound(ROOM_MISSING);
        return RemoteCommunityReadCursorSchema.parse({
          cursor,
          unreadCount: room.unreadCount ?? 0,
        });
      });
    },
  }),
];
