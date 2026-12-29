/**
 * What the owner's agents are doing in a room of a space, as the capabilities the mount serves on
 * `/api/communities` (DOR-4978): sending a message that waits again, and stopping their work.
 *
 * @module services/communities/doors/space-room-work-capabilities
 */
import { z } from 'zod';
import { problemBody } from '@dorkos/http-kit';
import { CommunityRefSchema } from '@dorkos/shared/community-adapter';
import { CommunityDeliverySnapshotSchema } from '@dorkos/shared/community-deliveries';
import { HaltRoomResponseSchema } from '@dorkos/shared/room-schemas';

import { defineCapability } from '../../core/capabilities/capability-definition.js';
import {
  getRemoteCommunityDeliverySnapshot,
  getRemoteCommunityLifecycle,
  retryRemoteCommunityDelivery,
} from '../remote/state.js';
import { verifiedConnection } from './space-access.js';
import {
  OWNER_NOTE,
  OWNER_ONLY,
  SPACE_ERRORS,
  localAgentIdField,
  spaceDoor,
  spaceNotFound,
  spaceRefField,
  spaceRoomIdField,
  spaceTargetOf,
  withSpaceProblems,
} from './space-doors.js';
import { spaceProblemError } from './space-problem-refusal.js';

/** The owner's agents at work in a space's rooms, part of the `spaces` domain. */
export const spaceRoomWorkCapabilities = [
  defineCapability({
    id: 'spaces.retry_delivery',
    title: 'Send an agent’s message to a space again',
    description:
      'Ends the wait before the next try of one of the owner’s agents’ messages that is waiting to ' +
      'send, named by its retry key. Answers the room’s waiting messages: 200 when the wait was ' +
      'ended, 202 when the message is already sending or queued.' +
      OWNER_ONLY,
    tier: 'act',
    area: null,
    areaNote: OWNER_NOTE,
    network: 'handler-rules',
    input: z.object({
      ref: CommunityRefSchema.describe(spaceRefField.description!),
      roomId: spaceRoomIdField.min(1).max(128),
      idempotencyKey: z.string().min(1).max(128).describe('The waiting message’s retry key.'),
    }),
    output: CommunityDeliverySnapshotSchema,
    surfaces: {
      http: {
        ...spaceDoor('post', '/rooms/{roomId}/deliveries/{idempotencyKey}/attempts'),
        params: { ref: 'ref', roomId: 'roomId', idempotencyKey: 'idempotencyKey' },
        successes: [202],
        inputRefusal: { detail: 'Use valid space, room and delivery identifiers.' },
      },
    },
    httpErrors: {
      ...SPACE_ERRORS,
      400: {
        description:
          '`invalid_request`: a space, room or retry key is not a valid identifier, or the space ' +
          'refused the request in a way not listed here',
      },
      409: {
        description:
          '`conflict` (that message can’t be sent again), `reconnect_required`, ' +
          '`space_limit_reached`, `space_unsupported` or `space_not_open`',
      },
    },
    invoke: async (_deps, input, context) => {
      const { owner, ref } = spaceTargetOf(context.personBar, input.ref);
      const { roomId, idempotencyKey } = input;
      return withSpaceProblems(async () => {
        await verifiedConnection(ref, owner, 'post');
        const result = await retryRemoteCommunityDelivery({
          communityRef: ref,
          remoteRoomId: roomId,
          ownerAuthorId: owner,
          idempotencyKey,
        });
        if (result === 'missing') throw spaceNotFound('That message isn’t waiting to send.');
        if (result === 'terminal')
          throw spaceProblemError(
            problemBody('conflict', { detail: 'That message can’t be sent again.' })
          );
        if (result === 'in-flight' || result === 'queued') context.httpAnswer?.status(202);
        return getRemoteCommunityDeliverySnapshot(ref, roomId, owner);
      });
    },
  }),
  defineCapability({
    id: 'spaces.halt_room',
    title: 'Stop your agents’ work in a room of a space',
    description:
      'Stops every one of the owner’s agents working in this room, on this computer only, and ' +
      'drops their messages still waiting to send there. `stopped: 0` means nothing was running.' +
      OWNER_ONLY,
    tier: 'act',
    area: null,
    areaNote: OWNER_NOTE,
    network: 'handler-rules',
    input: z.object({ ref: spaceRefField, roomId: spaceRoomIdField }),
    output: HaltRoomResponseSchema,
    surfaces: {
      http: {
        ...spaceDoor('post', '/rooms/{roomId}/halt'),
        params: { ref: 'ref', roomId: 'roomId' },
      },
    },
    httpErrors: SPACE_ERRORS,
    invoke: async (_deps, input, context) => {
      const { owner, ref } = spaceTargetOf(context.personBar, input.ref);
      return withSpaceProblems(async () => ({
        stopped: await getRemoteCommunityLifecycle().haltRoom(ref, input.roomId, owner),
      }));
    },
  }),
  defineCapability({
    id: 'spaces.halt_agent',
    title: 'Stop one agent’s work in a room of a space',
    description:
      'Stops one of the owner’s agents in this room only, on this computer. `stopped: 0` means it ' +
      'was not running there, or is not in the room.' +
      OWNER_ONLY,
    tier: 'act',
    area: null,
    areaNote: OWNER_NOTE,
    network: 'handler-rules',
    input: z.object({
      ref: spaceRefField,
      roomId: spaceRoomIdField,
      localAgentId: localAgentIdField,
    }),
    output: HaltRoomResponseSchema,
    surfaces: {
      http: {
        ...spaceDoor('post', '/rooms/{roomId}/agents/{localAgentId}/halt'),
        params: { ref: 'ref', roomId: 'roomId', localAgentId: 'localAgentId' },
      },
    },
    httpErrors: SPACE_ERRORS,
    invoke: async (_deps, input, context) => {
      const { owner, ref } = spaceTargetOf(context.personBar, input.ref);
      const { roomId, localAgentId } = input;
      return withSpaceProblems(async () => ({
        stopped: await getRemoteCommunityLifecycle().haltRoomAgent(
          ref,
          roomId,
          localAgentId,
          owner
        ),
      }));
    },
  }),
];
