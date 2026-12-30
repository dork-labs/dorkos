/**
 * A person's own side of a space's moderation, as the capabilities the mount serves on
 * `/api/communities` (DOR-2770, DOR-4978): whether they may post in a room now (a mute, slow mode,
 * the rules), accepting the rules, their name in the space, and reporting someone else's message
 * or another person.
 *
 * Each is the person's own business, so each also refuses an agent on this computer that holds the
 * owner's key (`spaceOwnerCheck`): it cannot read the owner's standing, agree to a space's rules,
 * pick the owner's name or file a report as them. The space refuses an agent credential on the same
 * routes. The adapter sends every one on the owner's own grant and never as an added agent.
 *
 * @module services/communities/doors/space-conduct-capabilities
 */
import { z } from 'zod';
import type { HttpSurface } from '@dorkos/shared/capabilities';
import {
  RemoteCommunityDisplayNameRequestSchema,
  RemoteCommunityDisplayNameResponseSchema,
  RemoteCommunityReportRequestSchema,
  RemoteCommunityRulesAcceptRequestSchema,
  RemoteCommunityRulesResponseSchema,
  RemoteCommunityStandingSchema,
} from '@dorkos/shared/community-views';

import { defineCapability } from '../../core/capabilities/capability-definition.js';
import { getRemoteCommunityAdapter } from '../remote/state.js';
import { verifiedConnection } from './space-access.js';
import {
  OWNER_NOTE,
  OWNER_ONLY,
  SPACE_ERRORS,
  spaceDoor,
  spaceRefField,
  spaceRoomIdField,
  spaceTargetOf,
  withSpaceProblems,
} from './space-doors.js';

/** Said in every description here, after who may ask. */
const OWN_BUSINESS =
  OWNER_ONLY +
  ' It is the owner’s own business in the space, so an agent, an API key or an approval token is ' +
  'refused even when it acts for the owner.';

/** One conduct path: the owner's bar, and no agent acting for them. */
function conductDoor(method: HttpSurface['method'], path: string) {
  return { ...spaceDoor(method, path), spaceOwnerCheck: 'no-agents' } as const;
}

/** The owner's own conduct in a space, part of the `spaces` domain. */
export const spaceConductCapabilities = [
  defineCapability({
    id: 'spaces.get_standing',
    title: 'Whether you may post in a room of a space now',
    description:
      'The owner’s own standing in one room: a mute and when it ends, the room’s slow mode, and ' +
      'the space’s rules with whether they were accepted.' +
      OWN_BUSINESS,
    tier: 'observe',
    area: null,
    areaNote: OWNER_NOTE,
    input: z.object({ ref: spaceRefField, roomId: spaceRoomIdField }),
    output: RemoteCommunityStandingSchema,
    surfaces: {
      http: {
        ...conductDoor('get', '/rooms/{roomId}/standing'),
        params: { ref: 'ref', roomId: 'roomId' },
      },
    },
    httpErrors: SPACE_ERRORS,
    invoke: async (_deps, input, context) => {
      const { owner, ref } = spaceTargetOf(context.personBar, input.ref);
      const { roomId } = input;
      return withSpaceProblems(async () => {
        await verifiedConnection(ref, owner, 'read');
        const standing = await getRemoteCommunityAdapter(ref, owner).getStanding(roomId);
        return RemoteCommunityStandingSchema.parse({ community: ref, roomId, ...standing });
      });
    },
  }),
  defineCapability({
    id: 'spaces.accept_rules',
    title: 'Accept a space’s rules',
    description:
      'Accepts the rules in exactly the `version` the owner read. Works in a space its host holds ' +
      'read-only too, since accepting changes nothing anyone sees.' +
      OWN_BUSINESS,
    tier: 'act',
    area: null,
    areaNote: OWNER_NOTE,
    network: 'handler-rules',
    input: RemoteCommunityRulesAcceptRequestSchema.extend({ ref: spaceRefField }),
    output: RemoteCommunityRulesResponseSchema,
    surfaces: {
      http: {
        ...conductDoor('put', '/rules/acceptance'),
        params: { ref: 'ref' },
        inputRefusal: { detail: 'Read the rules first.', issues: true },
      },
    },
    httpErrors: {
      ...SPACE_ERRORS,
      412: {
        description:
          '`precondition_failed` (the rules changed since that version: read them again), or ' +
          '`owner_changed` (the `X-DorkOS-Community-Owner` header names another owner)',
      },
    },
    invoke: async (_deps, input, context) => {
      const { owner, ref } = spaceTargetOf(context.personBar, input.ref);
      return withSpaceProblems(async () => {
        // A space its host holds reads as archived, so the connection cannot post, yet a person may
        // still accept its rules there, which changes nothing anyone sees (DOR-2836). Only reading
        // is checked here then, and the space decides.
        const connection = await verifiedConnection(ref, owner, 'read');
        if (connection.access?.lastKnown?.lifecycle !== 'archived')
          await verifiedConnection(ref, owner, 'post');
        const rules = await getRemoteCommunityAdapter(ref, owner).acceptRules(input.version);
        return RemoteCommunityRulesResponseSchema.parse({ community: ref, rules });
      }, 'accept-rules');
    },
  }),
  defineCapability({
    id: 'spaces.set_display_name',
    title: 'Change your name in a space',
    description: 'Sets the name the space shows for the owner.' + OWN_BUSINESS,
    tier: 'act',
    area: null,
    areaNote: OWNER_NOTE,
    network: 'handler-rules',
    input: RemoteCommunityDisplayNameRequestSchema.extend({ ref: spaceRefField }),
    output: RemoteCommunityDisplayNameResponseSchema,
    surfaces: {
      http: {
        ...conductDoor('put', '/me/display-name'),
        params: { ref: 'ref' },
        inputRefusal: { detail: 'Use letters, numbers and spaces, up to 128.', issues: true },
      },
    },
    httpErrors: {
      ...SPACE_ERRORS,
      409: {
        description:
          '`space_name_taken` (another member uses that name), `reconnect_required`, ' +
          '`space_limit_reached`, `space_unsupported` or `space_not_open`',
      },
    },
    invoke: async (_deps, input, context) => {
      const { owner, ref } = spaceTargetOf(context.personBar, input.ref);
      return withSpaceProblems(async () => {
        await verifiedConnection(ref, owner, 'post');
        const member = await getRemoteCommunityAdapter(ref, owner).setDisplayName(
          input.displayName
        );
        return RemoteCommunityDisplayNameResponseSchema.parse({
          community: ref,
          displayName: member.displayName,
        });
      }, 'rename');
    },
  }),
  defineCapability({
    id: 'spaces.report_message',
    title: 'Report a message to a space’s moderators',
    description: 'The note is read only by the space’s moderators.' + OWN_BUSINESS,
    tier: 'act',
    area: null,
    areaNote: OWNER_NOTE,
    network: 'handler-rules',
    input: RemoteCommunityReportRequestSchema.extend({
      ref: spaceRefField,
      roomId: spaceRoomIdField,
      entryId: z.string().describe('The message’s id in the space.'),
    }),
    output: z.unknown(),
    surfaces: {
      http: {
        ...conductDoor('post', '/rooms/{roomId}/entries/{entryId}/reports'),
        params: { ref: 'ref', roomId: 'roomId', entryId: 'entryId' },
        success: 204,
        inputRefusal: { detail: 'Pick a reason. Notes are up to 1,000 characters.', issues: true },
      },
    },
    httpErrors: {
      ...SPACE_ERRORS,
      409: {
        description:
          '`report_not_allowed` (you cannot report this message), `reconnect_required`, ' +
          '`space_limit_reached`, `space_unsupported` or `space_not_open`',
      },
    },
    invoke: async (_deps, { ref: sentRef, roomId, entryId, ...report }, context) => {
      const { owner, ref } = spaceTargetOf(context.personBar, sentRef);
      return withSpaceProblems(async () => {
        await verifiedConnection(ref, owner, 'post');
        await getRemoteCommunityAdapter(ref, owner).reportEntry(roomId, entryId, report);
        return {};
      }, 'report');
    },
  }),
  defineCapability({
    id: 'spaces.report_member',
    title: 'Report a person to a space’s moderators',
    description:
      'For what has no one message to point at: a name, or how someone acts. Only a person can be ' +
      'reported, never an agent. The note is read only by the space’s moderators.' +
      OWN_BUSINESS,
    tier: 'act',
    area: null,
    areaNote: OWNER_NOTE,
    network: 'handler-rules',
    input: RemoteCommunityReportRequestSchema.extend({
      ref: spaceRefField,
      memberId: z.string().describe('The person’s member id in the space.'),
    }),
    output: z.unknown(),
    surfaces: {
      http: {
        ...conductDoor('post', '/members/{memberId}/reports'),
        params: { ref: 'ref', memberId: 'memberId' },
        success: 204,
        inputRefusal: { detail: 'Pick a reason. Notes are up to 1,000 characters.', issues: true },
      },
    },
    httpErrors: {
      ...SPACE_ERRORS,
      409: {
        description:
          '`report_not_allowed` (you cannot report yourself), `reconnect_required`, ' +
          '`space_limit_reached`, `space_unsupported` or `space_not_open`',
      },
    },
    invoke: async (_deps, { ref: sentRef, memberId, ...report }, context) => {
      const { owner, ref } = spaceTargetOf(context.personBar, sentRef);
      return withSpaceProblems(async () => {
        await verifiedConnection(ref, owner, 'post');
        await getRemoteCommunityAdapter(ref, owner).reportMember(memberId, report);
        return {};
      }, 'report-member');
    },
  }),
];
