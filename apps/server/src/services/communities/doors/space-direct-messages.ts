/**
 * Direct messages with an agent in a space (DOR-2955): the person's own, and the ones someone has
 * with this install's own agents, which the owner reads through that agent and never posts in.
 *
 * Reading and posting in the person's own direct message use the ordinary room routes, since its id
 * is a room id. Every call goes through the owner's verified connection, and no credential reaches
 * the browser.
 *
 * @module services/communities/doors/space-direct-messages
 */
import { problemBody } from '@dorkos/http-kit';
import { AGENT_NOT_TAKING_DMS, type RemoteCommunityDm } from '@dorkos/shared/community-dm-views';
import type { CommunityWireDirectMessage } from '@dorkos/shared/community-wire';
import {
  CommunityCursorSchema,
  type CommunityCursor,
  type CommunityEntry,
  type CommunityRef,
} from '@dorkos/shared/community-adapter';

import { logger } from '../../../lib/logger.js';
import { getAgentDmsStore } from '../remote/dms/agent-dms-store.js';
import { PinnedHttpError } from '../remote/pinned-origin.js';
import { getRemoteCommunityAdapter, getRemoteCommunityEnrollmentStore } from '../remote/state.js';
import { remoteEntry } from './remote-views.js';
import { verifiedConnection } from './space-access.js';
import { AGENT_NOT_ADDED, spaceNotFound, type SpaceTarget } from './space-doors.js';
import { spaceProblemError } from './space-problem-refusal.js';

/** One direct message, as the app sees it. */
function project(
  ref: CommunityRef,
  dm: CommunityWireDirectMessage,
  readOnly: { localAgentId: string } | null
): RemoteCommunityDm {
  return {
    community: ref,
    roomId: dm.id,
    member: dm.member,
    agent: {
      memberId: dm.agent.memberId,
      displayName: dm.agent.displayName,
      ownerMemberId: dm.agent.ownerMemberId,
      ownerDisplayName: dm.agent.ownerDisplayName,
    },
    readOnly: readOnly !== null,
    ...(readOnly ? { localAgentId: readOnly.localAgentId } : {}),
    unreadCount: dm.unreadCount,
    createdAt: dm.createdAt,
  };
}

/** The most entries the owner's read-only copy holds, the history page's own limit. */
const TAIL = 100;
/** How many pages a first read follows to reach the newest; the poll catches up past it. */
const MAX_PAGES = 200;

type DmAdapter = ReturnType<typeof getRemoteCommunityAdapter>;

/**
 * The newest entries of a direct message, read as its agent: from `after` when given, else
 * following the space's oldest-first pages to the end. Returns at most {@link TAIL}, oldest first,
 * and the cursor to continue from when the read stopped before the end.
 */
async function readTail(
  adapter: DmAdapter,
  roomId: string,
  actingMemberId: string,
  after: CommunityCursor | undefined
): Promise<{ entries: CommunityEntry[]; nextCursor: CommunityCursor | null }> {
  let cursor = after;
  let tail: CommunityEntry[] = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const read = await adapter.listEntriesWithThreadRoot(roomId, {
      limit: TAIL,
      actingMemberId,
      ...(cursor ? { cursor } : {}),
    });
    tail = [...tail, ...read.entries].slice(-TAIL);
    if (!read.nextCursor) return { entries: tail, nextCursor: null };
    cursor = read.nextCursor;
    // A poll asks only for what is new: one page, and the cursor for the rest.
    if (after) return { entries: tail, nextCursor: cursor };
  }
  return { entries: tail, nextCursor: cursor ?? null };
}

/** One of the owner's agents, active in the space. */
function activeAgent({ owner, ref }: SpaceTarget, localAgentId: string | undefined) {
  const agent = getRemoteCommunityEnrollmentStore()
    .activeForOwner(ref, owner)
    .find((item) => item.localAgentId === localAgentId);
  if (!agent) throw spaceNotFound(AGENT_NOT_ADDED);
  return agent;
}

/** Refuse in a space that holds no direct messages. */
async function requireDirectMessages(adapter: DmAdapter): Promise<void> {
  if (await adapter.supportsDirectMessages()) return;
  throw spaceProblemError(
    problemBody('space_unsupported', { detail: 'This space doesn’t hold direct messages.' })
  );
}

/**
 * Whether the space holds direct messages, and the ones this install can open.
 *
 * @param target - The owner and the space.
 */
export async function listDirectMessages({ owner, ref }: SpaceTarget) {
  await verifiedConnection(ref, owner, 'read');
  const adapter = getRemoteCommunityAdapter(ref, owner);
  const available = await adapter.supportsDirectMessages();
  if (!available) return { community: ref, available, dms: [] };
  const own = (await adapter.listDirectMessages()).map((dm) => project(ref, dm, null));
  const seen = new Set(own.map((dm) => dm.roomId));
  const agents: RemoteCommunityDm[] = [];
  let incomplete = false;
  for (const enrollment of getRemoteCommunityEnrollmentStore().activeForOwner(ref, owner)) {
    // Someone else's direct message with this install's agent: read through the agent, and
    // never the owner's own, which is already listed above with its composer. One agent
    // whose read fails is left out, and the rest are still listed.
    let theirs: CommunityWireDirectMessage[];
    try {
      theirs = await adapter.listDirectMessages({ actingMemberId: enrollment.remoteMemberId });
    } catch (error) {
      incomplete = true;
      logger.warn("[space-direct-messages] couldn't list an agent's direct messages", {
        communityRef: ref,
        localAgentId: enrollment.localAgentId,
        error: error instanceof Error ? error.message : String(error),
      });
      continue;
    }
    for (const dm of theirs) {
      if (seen.has(dm.id)) continue;
      seen.add(dm.id);
      agents.push(project(ref, dm, { localAgentId: enrollment.localAgentId }));
    }
  }
  return {
    community: ref,
    available,
    dms: [...own, ...agents],
    ...(incomplete ? { incomplete } : {}),
  };
}

/**
 * Start the owner's direct message with an agent, or find the one started.
 *
 * @param target - The owner and the space.
 * @param agentMemberId - The agent, by its member id in the space.
 */
export async function startDirectMessage(
  { owner, ref }: SpaceTarget,
  agentMemberId: string
): Promise<RemoteCommunityDm> {
  await verifiedConnection(ref, owner, 'post');
  const adapter = getRemoteCommunityAdapter(ref, owner);
  await requireDirectMessages(adapter);
  try {
    return project(ref, await adapter.startDirectMessage(agentMemberId), null);
  } catch (error) {
    if (!(error instanceof PinnedHttpError) || error.remoteCode !== AGENT_NOT_TAKING_DMS)
      throw error;
    // The space's refusal to reach an agent that takes no direct messages, said plainly.
    throw spaceProblemError(
      problemBody('agent_not_taking_dms', { detail: 'This agent isn’t taking direct messages.' })
    );
  }
}

/**
 * Turn one of the owner's agents' direct messages on or off.
 *
 * @param target - The owner and the space.
 * @param localAgentId - The agent.
 * @param accepts - Whether people may message it directly.
 * @returns The setting as the space now holds it.
 */
export async function setAgentDirectMessages(
  target: SpaceTarget,
  localAgentId: string,
  accepts: boolean
): Promise<boolean> {
  const { owner, ref } = target;
  await verifiedConnection(ref, owner, 'enrollAgent');
  const agent = activeAgent(target, localAgentId);
  const adapter = getRemoteCommunityAdapter(ref, owner);
  await requireDirectMessages(adapter);
  const now = await adapter.setAgentDirectMessages(agent.remoteMemberId, accepts);
  await getAgentDmsStore().set(ref, owner, localAgentId, now);
  return now;
}

/**
 * Read a direct message someone has with one of the owner's agents, as that agent.
 *
 * @param target - The owner and the space.
 * @param read - The room, the agent, and the cursor to read on from.
 */
export async function readAgentDirectMessage(
  target: SpaceTarget,
  read: { roomId: string; agent?: string | undefined; after?: string | undefined }
) {
  const { owner, ref } = target;
  const agent = activeAgent(target, read.agent);
  const after = read.after ? CommunityCursorSchema.safeParse(read.after) : undefined;
  if (after && !after.success)
    throw spaceProblemError(problemBody('invalid_request', { detail: 'Use a valid cursor.' }));
  await verifiedConnection(ref, owner, 'read');
  const adapter = getRemoteCommunityAdapter(ref, owner);
  // Only one of this agent's direct messages: never a room the agent happens to be in.
  const theirs = await adapter.listDirectMessages({ actingMemberId: agent.remoteMemberId });
  if (!theirs.some((dm) => dm.id === read.roomId))
    throw spaceNotFound('That direct message isn’t here.');
  const page = await readTail(adapter, read.roomId, agent.remoteMemberId, after?.data);
  const entries = page.entries.map((entry) => remoteEntry(entry, owner));
  return {
    community: ref,
    roomId: read.roomId,
    entries,
    nextCursor: page.nextCursor,
    lastRemoteSeq: entries.at(-1)?.remoteSeq ?? 0,
    stale: false,
  };
}
