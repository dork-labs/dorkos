/**
 * Who each message in a chat is from.
 *
 * @module widgets/session/model/use-message-authors
 */
import { useCallback, useMemo } from 'react';
import type { AgentManifest } from '@dorkos/shared/mesh-schemas';
import { getAgentDisplayName, resolveAgentVisual } from '@/layers/shared/lib';
import type { ChatMessage, MessageAuthor } from '@/layers/shared/model';
import { useBuddyAgents } from '@/layers/entities/mesh';
import {
  resolveMessageAuthor,
  type MessageAuthorAgent,
  type MessageAuthorContext,
} from '@/layers/features/chat';
import { UNKNOWN_AGENT_NAME } from '@/layers/features/direct-message';

/** What {@link useMessageAuthors} reads: who the chat is with, as the transcript settled it. */
export interface MessageAuthorsInput {
  /** The agent a DM is with, whatever folder is selected. */
  dmAgent: MessageAuthorAgent | null;
  /** The agent at the folder, when it speaks for this chat. */
  folderAgent: AgentManifest | null | undefined;
  /** Whether the chat may still turn out to be an agent's nobody can name yet. */
  agentUnknown: boolean;
  /** The selected folder, which keys an unknown agent. */
  cwd: string | null;
  /** The chat's runtime, for a chat that is nobody's. */
  runtime: MessageAuthorContext['runtime'];
  /** What to call the person. */
  humanName: string | null | undefined;
}

/**
 * The function that says who a message is from.
 *
 * It keeps its identity until the authors themselves change, which is what lets
 * a long chat reuse its laid-out rows while words stream in (DOR-2912).
 *
 * @param input - See {@link MessageAuthorsInput}.
 */
export function useMessageAuthors({
  dmAgent,
  folderAgent,
  agentUnknown,
  cwd,
  runtime,
  humanName,
}: MessageAuthorsInput): (message: ChatMessage) => MessageAuthor {
  const buddyAgents = useBuddyAgents();
  const context = useMemo<MessageAuthorContext>(
    () => ({
      agent:
        dmAgent ??
        (folderAgent
          ? {
              id: folderAgent.id,
              displayName: getAgentDisplayName(folderAgent),
              ...resolveAgentVisual(folderAgent),
            }
          : agentUnknown
            ? { id: `unknown-agent:${cwd}`, displayName: UNKNOWN_AGENT_NAME }
            : null),
      runtime,
      ...(humanName ? { humanName } : {}),
      nicknameOf: (agentId) => buddyAgents.find((agent) => agent.id === agentId)?.nickname,
    }),
    [dmAgent, folderAgent, agentUnknown, cwd, runtime, humanName, buddyAgents]
  );
  return useCallback((message) => resolveMessageAuthor(message, context), [context]);
}
