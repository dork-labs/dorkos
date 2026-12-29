/**
 * The owner's agents in a space, as the capabilities the mount serves on `/api/communities`
 * (DOR-4978): which are added, adding one, removing one, and putting one in or out of a room. Each
 * goes through the owner's own verified connection; an agent's credential stays on this computer.
 *
 * @module services/communities/doors/space-agent-capabilities
 */
import { z } from 'zod';
import {
  RemoteCommunityEjectionResponseSchema,
  RemoteCommunityEnrollmentResponseSchema,
  RemoteCommunityEnrollmentsResponseSchema,
  RemoteCommunityEnrollRequestSchema,
} from '@dorkos/shared/community-views';

import {
  defineCapability,
  type CapabilityDeps,
} from '../../core/capabilities/capability-definition.js';
import { getAgentDmsStore } from '../remote/dms/agent-dms-store.js';
import { remoteRoomAccessOf } from '../remote/remote-community-adapter.js';
import {
  getRemoteCommunityAdapter,
  getRemoteCommunityEnrollmentStore,
  getRemoteCommunityLifecycle,
  getRemotePairingService,
  resolveRemoteCommunityLocalAgent,
} from '../remote/state.js';
import { verifiedConnection } from './space-access.js';
import {
  AGENT_NOT_ADDED,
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
  type SpaceTarget,
} from './space-doors.js';

/** The owner's name here, on their agents' rows. */
function ownerNameOf({ roomDeps }: CapabilityDeps, owner: string): string {
  return roomDeps?.rooms.authorRegistry.getById(owner)?.displayName ?? 'Owner';
}

/** The owner's added agents, each with the rooms it has joined. */
async function listAgents(deps: CapabilityDeps, { owner, ref }: SpaceTarget) {
  await verifiedConnection(ref, owner, 'enrollAgent');
  const adapter = getRemoteCommunityAdapter(ref, owner);
  const bindings = getRemoteCommunityEnrollmentStore().activeForOwner(ref, owner);
  const [agents, takingDms] = await Promise.all([
    adapter.listEnrolledAgents(),
    getAgentDmsStore().get(ref, owner),
  ]);
  const byRemoteId = new Map(agents.map((agent) => [agent.memberId, agent]));
  const joinedRooms = new Map(
    await Promise.all(
      bindings.map(
        async (binding) =>
          [
            binding.localAgentId,
            (await adapter.listRooms({ actingMemberId: binding.remoteMemberId }))
              .filter(
                (room) => room.archived === false && remoteRoomAccessOf(room)?.joined === true
              )
              .map((room) => room.roomId),
          ] as const
      )
    )
  );
  const ownerDisplayName = ownerNameOf(deps, owner);
  return bindings.flatMap((binding) => {
    const agent = byRemoteId.get(binding.remoteMemberId);
    if (!agent) return [];
    return [
      {
        community: ref,
        localAgentId: binding.localAgentId,
        remoteMemberId: agent.memberId,
        displayName: agent.displayName,
        ownerMemberId: agent.ownerMemberId ?? '',
        ownerDisplayName,
        roomIds: joinedRooms.get(binding.localAgentId) ?? [],
        active: true,
        acceptsDms: takingDms.includes(binding.localAgentId),
      },
    ];
  });
}

/** Add one of this computer's agents to the space, or recover the place it had there. */
async function addAgent(
  deps: CapabilityDeps,
  { owner, ref }: SpaceTarget,
  localAgentId: string,
  handle?: string
) {
  await verifiedConnection(ref, owner, 'enrollAgent');
  const localAgent = resolveRemoteCommunityLocalAgent(localAgentId);
  if (!localAgent) throw spaceNotFound('That agent isn’t on this computer.');
  const member = await getRemoteCommunityAdapter(ref, owner).recoverAgent({
    // Keep the public Mesh manifest id durable. The local author id is
    // intentionally private and is resolved again at dispatch time.
    agentId: localAgentId,
    displayName: localAgent.displayName,
    ...(handle ? { handle } : {}),
  });
  // The space starts every enrollment with direct messages off, a reused row included, so the
  // switch here never says less than the space does (DOR-2955).
  await getAgentDmsStore().set(ref, owner, localAgentId, false);
  getRemoteCommunityLifecycle().refreshSubscriptions();
  return {
    community: ref,
    localAgentId,
    remoteMemberId: member.memberId,
    displayName: member.displayName,
    ownerMemberId: member.ownerMemberId ?? '',
    ownerDisplayName: ownerNameOf(deps, owner),
    roomIds: [],
    active: true,
    acceptsDms: false,
  };
}

/** Ask the space to remove an agent, when the connection still may. False when it did not. */
async function revokeAtSpace({ owner, ref }: SpaceTarget, remoteMemberId: string) {
  try {
    const { status, access } = await getRemotePairingService().status(ref, owner);
    if (status !== 'connected' || access?.state !== 'verified' || !access.effective.enrollAgent)
      return false;
    await getRemoteCommunityAdapter(ref, owner).revokeAgent(remoteMemberId);
    return true;
  } catch {
    return false;
  }
}

/** Remove an agent here first, then at the space as far as it can be. */
async function removeAgent(target: SpaceTarget, localAgentId: string) {
  const { owner, ref } = target;
  const binding = getRemoteCommunityEnrollmentStore().findAnyRemoteMember(ref, localAgentId, owner);
  if (!binding) throw spaceNotFound(AGENT_NOT_ADDED);
  // Fence the exact local enrollment before any remote cleanup. This aborts
  // its stream and pending work, revokes only its mirror accessors, and
  // prevents a directory pass already in flight from restoring that grant.
  await getRemoteCommunityLifecycle().revokeEnrollment(ref, localAgentId, owner);
  await getAgentDmsStore().set(ref, owner, localAgentId, false);
  const remoteRevoked = await revokeAtSpace(target, binding.remoteMemberId);
  getRemoteCommunityLifecycle().refreshSubscriptions();
  return { localRevoked: true, remoteRevoked };
}

/** The member an added agent is in the space, once the connection may manage agents. */
async function addedMember({ owner, ref }: SpaceTarget, localAgentId: string): Promise<string> {
  await verifiedConnection(ref, owner, 'enrollAgent');
  const binding = getRemoteCommunityEnrollmentStore().findRemoteMember(ref, localAgentId, owner);
  if (!binding) throw spaceNotFound(AGENT_NOT_ADDED);
  return binding.remoteMemberId;
}

const AgentInputSchema = z.object({ ref: spaceRefField, localAgentId: localAgentIdField });
const RoomAgentInputSchema = AgentInputSchema.extend({ roomId: spaceRoomIdField });

/** The owner's agents in a space, part of the `spaces` domain. */
export const spaceAgentCapabilities = [
  defineCapability({
    id: 'spaces.list_agents',
    title: 'List your agents in a space',
    description:
      'This computer’s agents added to the space, with the rooms each has joined and whether it ' +
      'takes direct messages. Needs a connection that may add agents.' +
      OWNER_ONLY,
    tier: 'observe',
    area: null,
    areaNote: OWNER_NOTE,
    input: z.object({ ref: spaceRefField }),
    output: RemoteCommunityEnrollmentsResponseSchema,
    surfaces: { http: { ...spaceDoor('get', '/agents'), params: { ref: 'ref' } } },
    httpErrors: SPACE_ERRORS,
    invoke: async (deps, input, context) => {
      const target = spaceTargetOf(context.personBar, input.ref);
      return withSpaceProblems(async () =>
        RemoteCommunityEnrollmentsResponseSchema.parse({
          community: target.ref,
          agents: await listAgents(deps, target),
        })
      );
    },
  }),
  defineCapability({
    id: 'spaces.add_agent',
    title: 'Add an agent to a space',
    description:
      'Adds one of this computer’s agents to the space, or recovers its place there. Its name ' +
      'comes from the agent itself; `handle` picks its handle when the space’s choice is taken. ' +
      'It starts with direct messages off.' +
      OWNER_ONLY,
    tier: 'act',
    area: null,
    areaNote: OWNER_NOTE,
    network: 'handler-rules',
    input: RemoteCommunityEnrollRequestSchema.extend(AgentInputSchema.shape),
    output: RemoteCommunityEnrollmentResponseSchema,
    surfaces: {
      http: {
        ...spaceDoor('post', '/agents/{localAgentId}/enroll'),
        params: { ref: 'ref', localAgentId: 'localAgentId' },
        success: 201,
        inputRefusal: { detail: 'Use a valid space handle.', issues: true },
      },
    },
    httpErrors: {
      ...SPACE_ERRORS,
      403: {
        description:
          SPACE_ERRORS[403].description +
          ', or `space_wake_choice_required` (an open space asks the owner to pick who can wake ' +
          'their agents before it adds one)',
      },
    },
    invoke: async (deps, input, context) => {
      const target = spaceTargetOf(context.personBar, input.ref);
      return withSpaceProblems(
        async () =>
          RemoteCommunityEnrollmentResponseSchema.parse({
            agent: await addAgent(deps, target, input.localAgentId, input.handle),
          }),
        'enroll-agent'
      );
    },
  }),
  defineCapability({
    id: 'spaces.remove_agent',
    title: 'Remove an agent from a space',
    description:
      'Ends the agent’s place in the space on this computer first, then asks the space to remove ' +
      'it when the connection still may. `remoteRevoked` says whether the space did; this ' +
      'computer’s side is done either way.' +
      OWNER_ONLY,
    tier: 'act',
    area: null,
    areaNote: OWNER_NOTE,
    network: 'handler-rules',
    input: AgentInputSchema,
    output: RemoteCommunityEjectionResponseSchema,
    surfaces: {
      http: {
        ...spaceDoor('delete', '/agents/{localAgentId}'),
        params: { ref: 'ref', localAgentId: 'localAgentId' },
      },
    },
    httpErrors: SPACE_ERRORS,
    invoke: async (_deps, input, context) => {
      const target = spaceTargetOf(context.personBar, input.ref);
      return withSpaceProblems(async () =>
        RemoteCommunityEjectionResponseSchema.parse(await removeAgent(target, input.localAgentId))
      );
    },
  }),
  defineCapability({
    id: 'spaces.add_agent_to_room',
    title: 'Put one of your agents in a room of a space',
    description:
      'The agent must already be added to the space. Needs a connection that may add agents.' +
      OWNER_ONLY,
    tier: 'act',
    area: null,
    areaNote: OWNER_NOTE,
    network: 'handler-rules',
    input: RoomAgentInputSchema,
    output: z.unknown(),
    surfaces: {
      http: {
        ...spaceDoor('post', '/rooms/{roomId}/agents/{localAgentId}/membership'),
        params: { ref: 'ref', roomId: 'roomId', localAgentId: 'localAgentId' },
        success: 204,
      },
    },
    httpErrors: SPACE_ERRORS,
    invoke: async (_deps, input, context) => {
      const target = spaceTargetOf(context.personBar, input.ref);
      return withSpaceProblems(async () => {
        const member = await addedMember(target, input.localAgentId);
        await getRemoteCommunityAdapter(target.ref, target.owner).addMember(input.roomId, member);
        getRemoteCommunityLifecycle().refreshSubscriptions();
        return {};
      });
    },
  }),
  defineCapability({
    id: 'spaces.remove_agent_from_room',
    title: 'Take one of your agents out of a room of a space',
    description:
      'Removes the agent from the room at the space, then stops its work in that room on this ' +
      'computer.' +
      OWNER_ONLY,
    tier: 'act',
    area: null,
    areaNote: OWNER_NOTE,
    network: 'handler-rules',
    input: RoomAgentInputSchema,
    output: RemoteCommunityEjectionResponseSchema,
    surfaces: {
      http: {
        ...spaceDoor('delete', '/rooms/{roomId}/agents/{localAgentId}/membership'),
        params: { ref: 'ref', roomId: 'roomId', localAgentId: 'localAgentId' },
      },
    },
    httpErrors: SPACE_ERRORS,
    invoke: async (_deps, input, context) => {
      const target = spaceTargetOf(context.personBar, input.ref);
      const { owner, ref } = target;
      const { roomId, localAgentId } = input;
      return withSpaceProblems(async () => {
        const member = await addedMember(target, localAgentId);
        await getRemoteCommunityAdapter(ref, owner).removeMember(roomId, member);
        await getRemoteCommunityLifecycle().leaveRoom(ref, roomId, localAgentId, owner);
        return RemoteCommunityEjectionResponseSchema.parse({
          localRevoked: true,
          remoteRevoked: true,
        });
      });
    },
  }),
];
