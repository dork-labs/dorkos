/**
 * Following somebody's browser inside a room, as capabilities the mount serves on the paths the
 * app always used (DOR-4978, spec `canvas-agent-seat` §6):
 *
 * | Capability         | Path                               |
 * | ------------------ | ---------------------------------- |
 * | `rooms.follow`     | `PUT /api/rooms/{id}/follow`       |
 * | `rooms.unfollow`   | `DELETE /api/rooms/{id}/follow`    |
 * | `rooms.share_view` | `POST /api/rooms/{id}/follow/view` |
 *
 * **People only, both ends.** An agent has no view to share and nothing to follow with, so an
 * agent caller is refused `PEOPLE_ONLY` before any room is read, and the service refuses a claim
 * that names an agent.
 *
 * **Membership is the gate**, the same one the room's stream uses: an unknown room and a room the
 * caller is not in answer identically, so a room id is never a capability.
 *
 * Nothing here is written down: a claim lives in this process and lapses unless it is restated
 * ({@link RoomFollowService}). Each call leaves the registry's one audit row and no second one,
 * because the app sends these on a beat.
 *
 * @module server/services/rooms/follow/room-follow-capabilities
 */
import { z } from 'zod';
import {
  FollowRoomMemberRequestSchema,
  PublishRoomViewRequestSchema,
  PublishRoomViewResponseSchema,
} from '@dorkos/shared/room-schemas';

import { defineCapability } from '../../core/capabilities/capability-definition.js';
import { roomCallerOf } from '../doors/room-door-caller.js';
import { RoomError } from '../room-errors.js';
import { requireRoomDeps } from '../service/room-capability-answers.js';

/** What every one shares: no permission area, and reached from the network as before. */
const FOLLOW = {
  tier: 'act',
  area: null,
  areaNote: 'a person’s own view of a room; an agent is refused',
  network: 'handler-rules',
} as const;

const RoomIdField = z.string().min(1).describe('The room, by its id.');

const PEOPLE_ONLY = {
  description: 'The caller is an agent, which cannot follow or be followed (`person_only`).',
};
const NO_ROOM = {
  description: '`room_not_found`: no such room, or the caller isn’t on its roster.',
};

/**
 * The author id of the person calling. Asked before any room state is touched, so an agent
 * publishes nothing and learns nothing about the room.
 *
 * @param caller - The room routes' own caller.
 * @throws {RoomError} `PEOPLE_ONLY` when an agent is calling.
 */
function personIdOf({ author }: ReturnType<typeof roomCallerOf>): string {
  if (author.kind !== 'human') {
    throw new RoomError('PEOPLE_ONLY', 'Only a person can follow somebody, or be followed.');
  }
  return author.id;
}

/** `rooms.follow`: start following somebody, or say you still are. */
const followCapability = defineCapability({
  ...FOLLOW,
  id: 'rooms.follow',
  title: 'Follow somebody’s browser in this room, or say you still are',
  description:
    'While you follow somebody, your Browser tab goes where theirs goes. Call this again about ' +
    'every ten seconds to say you are still there: a claim nobody restates lapses after thirty, ' +
    'which is what makes a closed tab, a crashed browser and a lost network the same event. ' +
    'Following somebody new replaces whoever you were following, because a panel can only be in ' +
    'one place. The person you follow is told, and starts sharing their position only then, so a ' +
    'room where nobody follows anybody carries nothing extra at all.',
  input: FollowRoomMemberRequestSchema.extend({ roomId: RoomIdField }),
  output: z.unknown(),
  surfaces: {
    http: {
      method: 'put',
      path: '/api/rooms/{id}/follow',
      params: { id: 'roomId' },
      success: 204,
      roomCaller: 'after-input',
    },
  },
  httpErrors: {
    400: { description: 'The request named you (`invalid_request`), or was malformed.' },
    403: PEOPLE_ONLY,
    404: NO_ROOM,
    429: { description: 'This machine is already holding as many claims as it will.' },
  },
  invoke: async (deps, { roomId, memberId }, context) => {
    const caller = roomCallerOf(context, 'rooms.follow');
    requireRoomDeps(deps).follow.follow(roomId, personIdOf(caller), memberId);
  },
});

/** `rooms.unfollow`: stop following whoever the caller was following here. */
const unfollowCapability = defineCapability({
  ...FOLLOW,
  id: 'rooms.unfollow',
  title: 'Stop following whoever you were following here',
  description:
    'Answers the same way whether or not there was anything to stop, so pressing the toggle off ' +
    'twice, or a page closing after its claim already lapsed, is not an error. The person you ' +
    'were following is told, and goes quiet unless somebody else is still following them.',
  input: z.object({ roomId: RoomIdField }),
  output: z.unknown(),
  surfaces: {
    http: {
      method: 'delete',
      path: '/api/rooms/{id}/follow',
      params: { id: 'roomId' },
      success: 204,
      roomCaller: true,
    },
  },
  httpErrors: { 403: PEOPLE_ONLY },
  invoke: async (deps, { roomId }, context) => {
    const caller = roomCallerOf(context, 'rooms.unfollow');
    requireRoomDeps(deps).follow.unfollow(roomId, personIdOf(caller));
  },
});

/** `rooms.share_view`: say where the caller is looking, for whoever follows them. */
const shareViewCapability = defineCapability({
  ...FOLLOW,
  id: 'rooms.share_view',
  title: 'Say where you are looking, for whoever is following you',
  description:
    'Send at most once every 250 ms, and only while somebody is following you. It carries which ' +
    'document you are on, the page your browser is showing and how far down you have scrolled, ' +
    'never anything that is IN the page. The answer says whether anybody was following: `false` ' +
    'means stop sending, which is how a tab that missed the "nobody is following you any more" ' +
    'message goes quiet on its own.',
  input: PublishRoomViewRequestSchema.extend({ roomId: RoomIdField }),
  output: PublishRoomViewResponseSchema,
  surfaces: {
    http: {
      method: 'post',
      path: '/api/rooms/{id}/follow/view',
      params: { id: 'roomId' },
      roomCaller: 'after-input',
    },
  },
  httpErrors: {
    400: { description: 'The body is not one this accepts (`invalid_request`).' },
    403: PEOPLE_ONLY,
    404: NO_ROOM,
  },
  invoke: async (deps, { roomId, ...view }, context) => {
    const caller = roomCallerOf(context, 'rooms.share_view');
    return {
      followed: requireRoomDeps(deps).follow.publishView(roomId, personIdOf(caller), view),
    };
  },
});

/** The follow verbs, appended to the rooms domain (`handoff/seat-capabilities.ts`). */
export const roomFollowCapabilities = [followCapability, unfollowCapability, shareViewCapability];
