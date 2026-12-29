/**
 * Direct messages with an agent in a space, as the capabilities the mount serves on
 * `/api/communities` (DOR-4978). What each does is in `space-direct-messages.ts`.
 *
 * @module services/communities/doors/space-direct-message-capabilities
 */
import { z } from 'zod';
import {
  RemoteCommunityAgentDmsRequestSchema,
  RemoteCommunityAgentDmsResponseSchema,
  RemoteCommunityDmsResponseSchema,
  RemoteCommunityStartDmRequestSchema,
  RemoteCommunityStartDmResponseSchema,
} from '@dorkos/shared/community-dm-views';
import { RemoteCommunityHistoryResponseSchema } from '@dorkos/shared/community-views';

import { defineCapability } from '../../core/capabilities/capability-definition.js';
import {
  listDirectMessages,
  readAgentDirectMessage,
  setAgentDirectMessages,
  startDirectMessage,
} from './space-direct-messages.js';
import {
  OWNER_NOTE,
  OWNER_ONLY,
  SPACE_ERRORS,
  localAgentIdField,
  spaceDoor,
  spaceRefField,
  spaceTargetOf,
  withSpaceProblems,
} from './space-doors.js';

/** Direct messages in a space, part of the `spaces` domain. */
export const spaceDirectMessageCapabilities = [
  defineCapability({
    id: 'spaces.list_direct_messages',
    title: 'List direct messages in a space',
    description:
      'Whether the space holds direct messages (`available`), the owner’s own, and the ones ' +
      'others have with the owner’s agents, which the owner reads through that agent ' +
      '(`readOnly`). When one agent’s can’t be read, the rest are listed and `incomplete` is true.' +
      OWNER_ONLY,
    tier: 'observe',
    area: null,
    areaNote: OWNER_NOTE,
    input: z.object({ ref: spaceRefField }),
    output: RemoteCommunityDmsResponseSchema,
    surfaces: { http: { ...spaceDoor('get', '/dms'), params: { ref: 'ref' } } },
    httpErrors: SPACE_ERRORS,
    invoke: async (_deps, input, context) => {
      const target = spaceTargetOf(context.personBar, input.ref);
      return withSpaceProblems(async () =>
        RemoteCommunityDmsResponseSchema.parse(await listDirectMessages(target))
      );
    },
  }),
  defineCapability({
    id: 'spaces.start_direct_message',
    title: 'Start a direct message with an agent in a space',
    description:
      'Starts a direct message with an agent in the space, named by its member id there, or finds ' +
      'the one already started. Read and post in it through the room routes, by its `roomId`.' +
      OWNER_ONLY,
    tier: 'act',
    area: null,
    areaNote: OWNER_NOTE,
    network: 'handler-rules',
    input: RemoteCommunityStartDmRequestSchema.extend({ ref: spaceRefField }),
    output: RemoteCommunityStartDmResponseSchema,
    surfaces: {
      http: {
        ...spaceDoor('post', '/dms'),
        params: { ref: 'ref' },
        inputRefusal: { detail: 'Name the agent to message.', issues: true },
      },
    },
    httpErrors: {
      ...SPACE_ERRORS,
      409: {
        description:
          '`agent_not_taking_dms` (that agent takes no direct messages), `space_unsupported` (the ' +
          'space holds no direct messages), `reconnect_required`, `space_limit_reached`, ' +
          '`space_not_open` or `reply_on_top_level_only`',
      },
    },
    invoke: async (_deps, input, context) => {
      const target = spaceTargetOf(context.personBar, input.ref);
      return withSpaceProblems(async () =>
        RemoteCommunityStartDmResponseSchema.parse({
          dm: await startDirectMessage(target, input.agentMemberId),
        })
      );
    },
  }),
  defineCapability({
    id: 'spaces.set_agent_direct_messages',
    title: 'Turn an agent’s direct messages in a space on or off',
    description:
      'Sets whether people may message one of the owner’s agents directly, and answers the ' +
      'setting as the space now holds it.' +
      OWNER_ONLY,
    tier: 'act',
    area: null,
    areaNote: OWNER_NOTE,
    network: 'handler-rules',
    input: RemoteCommunityAgentDmsRequestSchema.extend({
      ref: spaceRefField,
      localAgentId: localAgentIdField,
    }),
    output: RemoteCommunityAgentDmsResponseSchema,
    surfaces: {
      http: {
        ...spaceDoor('put', '/agents/{localAgentId}/dms'),
        params: { ref: 'ref', localAgentId: 'localAgentId' },
        inputRefusal: { detail: 'Say whether it takes direct messages.', issues: true },
      },
    },
    httpErrors: SPACE_ERRORS,
    invoke: async (_deps, input, context) => {
      const target = spaceTargetOf(context.personBar, input.ref);
      const { localAgentId, accepts } = input;
      return withSpaceProblems(
        async () =>
          RemoteCommunityAgentDmsResponseSchema.parse({
            localAgentId,
            acceptsDms: await setAgentDirectMessages(target, localAgentId, accepts),
          }),
        'enroll-agent'
      );
    },
  }),
  defineCapability({
    id: 'spaces.read_agent_direct_message',
    title: 'Read a direct message with one of your agents in a space',
    description:
      'Reads, through the agent, a direct message someone has with one of the owner’s agents: the ' +
      'newest 100 entries, oldest first, or one page of what came after `after`. Read-only. Only a ' +
      'room that is one of that agent’s direct messages is read.' +
      OWNER_ONLY,
    tier: 'observe',
    area: null,
    areaNote: OWNER_NOTE,
    input: z.object({
      ref: spaceRefField,
      roomId: z.string().describe('The direct message’s room id.'),
      agent: localAgentIdField
        .optional()
        .describe('The owner’s agent whose direct message it is. Without one, the answer is 404.'),
      after: z
        .string()
        .optional()
        .describe('A cursor this route answered as `nextCursor`: read only what came after it.'),
    }),
    output: RemoteCommunityHistoryResponseSchema,
    surfaces: {
      http: {
        ...spaceDoor('get', '/dms/{roomId}/entries'),
        params: { ref: 'ref', roomId: 'roomId' },
      },
    },
    httpErrors: SPACE_ERRORS,
    invoke: async (_deps, { ref, ...read }, context) => {
      const target = spaceTargetOf(context.personBar, ref);
      return withSpaceProblems(async () =>
        RemoteCommunityHistoryResponseSchema.parse(await readAgentDirectMessage(target, read))
      );
    },
  }),
];
