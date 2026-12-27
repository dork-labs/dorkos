import { useMemo } from 'react';
import { agentAuthorRef, type AuthorRef } from '@dorkos/shared/room-schemas';
import type { AgentPathEntry } from '@dorkos/shared/mesh-schemas';
import {
  resolveAgentVisual,
  useAvatarPackage,
  useBlockBuddies,
  type AgentVisual,
} from '@/layers/shared/lib';
import { useMeshAgentPaths } from './use-mesh-agent-paths';

const NONE: readonly AgentPathEntry[] = [];

/**
 * The fleet, for a surface that knows which agent it draws but not its nickname
 * (DOR-5800): a message from another chat, an approval, a new agent's first
 * screen. Empty while the Block Buddies experiment is off, and nothing is asked
 * of the server then, so those surfaces draw exactly what they always did.
 */
export function useBuddyAgents(): readonly AgentPathEntry[] {
  const { on } = useBlockBuddies();
  const { data } = useMeshAgentPaths({ enabled: on });
  return on ? (data?.agents ?? NONE) : NONE;
}

/**
 * An agent's nickname, or undefined when another agent's draws the same face: that
 * face names neither. The package judges, since only it knows which spellings meet.
 */
function useOwnNickname(
  agents: readonly AgentPathEntry[],
  agent: AgentPathEntry | undefined
): string | undefined {
  const avatars = useAvatarPackage();
  const nickname = agent?.nickname;
  // Nothing draws until the package is here, so there is no face to give away yet.
  if (nickname === undefined || typeof avatars !== 'object' || avatars === null) return undefined;
  const shared = agents.some(
    (other) =>
      other.id !== agent?.id &&
      other.nickname !== undefined &&
      avatars.sameFace(nickname, other.nickname)
  );
  return shared ? undefined : nickname;
}

/**
 * The nickname of the agent with this id, for its Block Buddy. Undefined when two
 * agents share it, so the caller keeps the face it draws without one.
 *
 * @param agentId - The agent's id, when the surface knows it.
 */
export function useBuddyNickname(agentId: string | undefined): string | undefined {
  const agents = useBuddyAgents();
  const agent = agentId === undefined ? undefined : agents.find((entry) => entry.id === agentId);
  return useOwnNickname(agents, agent);
}

/**
 * The nickname of the agent whose folder this is, for its Block Buddy.
 *
 * There is deliberately no lookup by name: agents write their own, so a match on
 * one could put another agent's face on a request it never made.
 *
 * @param agentPath - The agent's folder, when the surface knows it.
 */
export function useBuddyNicknameAtPath(agentPath: string | null | undefined): string | undefined {
  const agents = useBuddyAgents();
  const agent = agentPath ? agents.find((entry) => entry.projectPath === agentPath) : undefined;
  return useOwnNickname(agents, agent);
}

/**
 * The faces of a direct message's agents while the experiment is on, for a mark
 * whose room carries no nicknames. Undefined when it is off or any agent is missing: a
 * group drawn with one face would pass for a chat with that agent alone.
 *
 * @param participants - Who is in the room, as the list query carries them.
 */
export function useBuddyRoomFaces(
  participants: readonly AuthorRef[] | null | undefined
): AgentVisual[] | undefined {
  const agents = useBuddyAgents();
  return useMemo(() => {
    if (agents.length === 0 || !participants) return undefined;
    const members = participants.filter((author) => author.kind === 'agent');
    const faces = members.flatMap((author) => {
      if (author.agentRef === undefined) return [];
      const agent = agents.find((entry) => agentAuthorRef(entry.projectPath) === author.agentRef);
      return agent ? [resolveAgentVisual(agent)] : [];
    });
    return faces.length > 0 && faces.length === members.length ? faces : undefined;
  }, [agents, participants]);
}
